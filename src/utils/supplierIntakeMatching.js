import { getPurchaseCostBreakdown } from './gstPricing.js';
import { findMatchingInventoryVariant } from './inventoryVariantMatch.js';

const normalizeName = value => String(value || '')
  .toLowerCase()
  .replace(/\bswm\b/g, 'samsung washing machine')
  .replace(/\bt\/c\b|\btype\s*-?\s*c\b/g, 'typec')
  .replace(/[^a-z0-9]+/g, ' ')
  .trim()
  .replace(/\s+/g, ' ');

const moneyEqual = (left, right) => Number.isFinite(Number(left))
  && Number.isFinite(Number(right))
  && Math.abs(Number(left) - Number(right)) <= 0.02;

const sameTaxRate = (left, right) => Math.abs((Number(left) || 0) - (Number(right) || 0)) <= 0.01;

const supplierAliasMatches = (product, supplierId, sourceName) => {
  if (!supplierId || !sourceName) return false;
  const source = normalizeName(sourceName);
  return (product?.supplierPurchases || []).some(purchase =>
    String(purchase.supplierId || '') === String(supplierId)
    && normalizeName(purchase.supplierProductName) === source
  );
};

const hasSameProductIdentity = (product, candidate, supplierId) => {
  if (supplierAliasMatches(product, supplierId, candidate.name)) return true;
  return Boolean(findMatchingInventoryVariant([product], candidate));
};

const purchaseHasSameCost = (purchase, candidate) => {
  const incomingRate = candidate.gstRate;
  const purchaseRate = purchase.gstRate;
  if (incomingRate != null && purchaseRate != null && !sameTaxRate(incomingRate, purchaseRate)) return false;

  if (candidate.unitCostIncludesGst != null && purchase.unitCostIncludesGst != null
    && incomingRate != null && purchaseRate != null) {
    const incomingGross = getPurchaseCostBreakdown(candidate.unitCost, incomingRate, candidate.unitCostIncludesGst).gross;
    const priorGross = Number(purchase.unitCost ?? purchase.grossUnitCost);
    return moneyEqual(incomingGross, priorGross);
  }

  // Exact entered-price comparisons let historical/manual stock match when
  // the bill parser cannot confidently determine whether GST is included.
  return moneyEqual(candidate.unitCost, purchase.unitCostEntered)
    && (incomingRate == null || purchaseRate == null || sameTaxRate(incomingRate, purchaseRate));
};

const productHasSameCost = (product, candidate) => {
  const storedRate = Number(product.gstRate ?? (product.isGst ? 18 : 0)) || 0;
  const rate = candidate.gstRate ?? storedRate;
  const incomingKnown = candidate.unitCostIncludesGst;
  const storedKnown = product.buyPriceIncludesGst;

  if (candidate.gstRate != null && (product.gstRate != null || product.isGst != null)
    && !sameTaxRate(candidate.gstRate, storedRate)) return false;

  if (incomingKnown != null && storedKnown != null && sameTaxRate(rate, storedRate)) {
    const incomingGross = getPurchaseCostBreakdown(candidate.unitCost, rate, incomingKnown).gross;
    const storedGross = Number(product.buyPrice ?? product.buyCostEntered);
    return moneyEqual(incomingGross, storedGross);
  }

  return moneyEqual(candidate.unitCost, product.buyCostEntered);
};

/**
 * Reuse a unique matching inventory product even when its buy cost changes.
 * A purchase-cost change belongs in supplier purchase history; it must not
 * erase the owner's retail price or create a duplicate SKU. When multiple
 * same-identity variants exist, use an exact cost match to disambiguate them.
 */
export function findSupplierIntakeMatch(inventory, candidate, supplierId) {
  const sourceName = candidate?.name || candidate?.productName;
  if (!sourceName || !Number.isFinite(Number(candidate?.unitCost)) || Number(candidate.unitCost) <= 0) return null;

  const identityMatches = (inventory || []).filter(product => {
    const hasStoredTaxClass = product?.gstRate != null || product?.isGst != null;
    const storedRate = Number(product?.gstRate ?? (product?.isGst ? 18 : 0)) || 0;
    if (candidate?.gstRate != null && hasStoredTaxClass && !sameTaxRate(candidate.gstRate, storedRate)) return false;
    return hasSameProductIdentity(product, { ...candidate, name: sourceName }, supplierId);
  });
  if (!identityMatches.length) return null;
  if (identityMatches.length === 1) return identityMatches[0];

  const costMatches = identityMatches.filter(product => {
    const supplierPurchases = (product.supplierPurchases || []).filter(purchase =>
      String(purchase.supplierId || '') === String(supplierId || '')
      && normalizeName(purchase.supplierProductName) === normalizeName(sourceName)
    );
    if (supplierPurchases.length) return supplierPurchases.some(purchase => purchaseHasSameCost(purchase, candidate));
    return productHasSameCost(product, candidate);
  });

  return costMatches.length === 1 ? costMatches[0] : null;
}

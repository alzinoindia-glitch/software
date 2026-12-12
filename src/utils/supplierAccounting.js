import { getPurchaseCostBreakdown } from './gstPricing.js';

export const getSupplierBillKey = bill => {
  const invoiceNumber = String(bill?.invoiceNumber || '').trim().toLocaleLowerCase();
  return invoiceNumber ? `invoice:${invoiceNumber}` : `id:${bill?.id || ''}`;
};

const unitTaxablePurchaseCost = (unit, fallbackCost = 0, fallbackTaxableCost = null, fallbackGstRate = 0) => {
  const record = unit?.unitRecord ? { ...unit.unitRecord, ...unit } : (unit || {});
  const rate = Math.max(0, Number(record.purchaseGstRate ?? fallbackGstRate) || 0);
  if (record.taxablePurchaseCost !== undefined && record.taxablePurchaseCost !== null && record.taxablePurchaseCost !== '') {
    return Math.max(0, Number(record.taxablePurchaseCost) || 0);
  }
  if (record.purchaseCostEntered !== undefined && record.purchaseCostEntered !== null && record.purchaseCostEntered !== '') {
    return getPurchaseCostBreakdown(record.purchaseCostEntered, rate, record.purchaseCostIncludesGst !== false).taxable;
  }
  if (record.purchaseCost !== undefined && record.purchaseCost !== null && record.purchaseCost !== '') {
    return rate > 0 ? getPurchaseCostBreakdown(record.purchaseCost, rate, true).taxable : Math.max(0, Number(record.purchaseCost) || 0);
  }
  if (fallbackTaxableCost !== null && fallbackTaxableCost !== undefined && fallbackTaxableCost !== '') {
    return Math.max(0, Number(fallbackTaxableCost) || 0);
  }
  return rate > 0 ? getPurchaseCostBreakdown(fallbackCost, rate, true).taxable : Math.max(0, Number(fallbackCost) || 0);
};

const unitGrossPurchaseCost = (unit, fallbackCost = 0, fallbackGstRate = 0) => {
  const record = unit?.unitRecord ? { ...unit.unitRecord, ...unit } : (unit || {});
  const rate = Math.max(0, Number(record.purchaseGstRate ?? fallbackGstRate) || 0);
  if (record.purchaseCostEntered !== undefined && record.purchaseCostEntered !== null && record.purchaseCostEntered !== '') {
    return getPurchaseCostBreakdown(record.purchaseCostEntered, rate, record.purchaseCostIncludesGst !== false).gross;
  }
  if (record.purchaseCost !== undefined && record.purchaseCost !== null && record.purchaseCost !== '') {
    return Math.max(0, Number(record.purchaseCost) || 0);
  }
  if (record.taxablePurchaseCost !== undefined && record.taxablePurchaseCost !== null && record.taxablePurchaseCost !== '') {
    const taxable = Math.max(0, Number(record.taxablePurchaseCost) || 0);
    return getPurchaseCostBreakdown(taxable, rate, false).gross;
  }
  return Math.max(0, Number(fallbackCost) || 0);
};

// A non-GST cash memo/estimate has no output tax to remove from sales. Compare
// it against the full supplier-paid cost, instead of subtracting input GST a
// second time from purchase cost. GST invoices continue using taxable cost.
export const getInvoiceItemProfitCost = (item, { includePurchaseGst = false } = {}) => {
  const quantity = Math.max(0, Number(item?.qty) || 0);
  const soldUnits = item?.soldUnitRecords || [];
  if (includePurchaseGst) {
    if (item?.costOfGoods !== undefined && item.costOfGoods !== null && item.costOfGoods !== '') {
      return Math.max(0, Number(item.costOfGoods) || 0);
    }
    if (soldUnits.length) {
      const soldCount = Math.min(quantity, soldUnits.length);
      const soldCost = soldUnits.slice(0, soldCount).reduce((sum, unit) => sum + unitGrossPurchaseCost(unit, item?.buyPrice, item?.purchaseGstRate || 0), 0);
      const fallbackGross = item?.buyPriceIncludesGst === false
        ? getPurchaseCostBreakdown(item?.buyPrice || 0, item?.purchaseGstRate || 0, false).gross
        : Math.max(0, Number(item?.buyPrice) || 0);
      return soldCost + Math.max(0, quantity - soldCount) * fallbackGross;
    }
    if (item?.buyPrice !== undefined && item.buyPrice !== null && item.buyPrice !== '') {
      return (item.buyPriceIncludesGst === false
        ? getPurchaseCostBreakdown(item.buyPrice, item.purchaseGstRate || 0, false).gross
        : Math.max(0, Number(item.buyPrice) || 0)) * quantity;
    }
  }
  if (soldUnits.length) {
    return soldUnits.slice(0, quantity).reduce((sum, unit) => sum + unitTaxablePurchaseCost(unit, item?.buyPrice, null, item?.purchaseGstRate || 0), 0)
      + Math.max(0, quantity - soldUnits.length) * unitTaxablePurchaseCost(
        null,
        item?.buyPrice,
        item?.profitCostPerUnit ?? item?.buyCostBase,
        item?.purchaseGstRate || 0
      );
  }
  if (item?.profitCostPerUnit !== undefined && item.profitCostPerUnit !== null && Number.isFinite(Number(item.profitCostPerUnit))) {
    return Math.max(0, Number(item.profitCostPerUnit)) * quantity;
  }
  if (item?.profitCostOfGoods !== undefined && item.profitCostOfGoods !== null && Number.isFinite(Number(item.profitCostOfGoods))) {
    return Math.max(0, Number(item.profitCostOfGoods));
  }
  if (item?.buyCostBase !== undefined && item.buyCostBase !== null && item.buyCostBase !== '') {
    return Math.max(0, Number(item.buyCostBase) || 0) * quantity;
  }
  return Math.max(0, Number(item?.buyPrice) || 0) * quantity;
};

const hasAmount = value => value !== undefined && value !== null && value !== '' && Number.isFinite(Number(value));

export const getCompleteSupplierAllocationCost = item => {
  const quantity = Math.max(0, Number(item?.qty) || 0);
  if (!quantity || !Array.isArray(item?.supplierAllocations) || !item.supplierAllocations.length) return null;
  let remaining = quantity;
  let total = 0;
  for (const allocation of item.supplierAllocations) {
    const allocationQuantity = Math.max(0, Number(allocation?.quantity) || 0);
    if (!allocationQuantity) continue;
    const allocationTotal = hasAmount(allocation?.purchaseCostTotal)
      ? Math.max(0, Number(allocation.purchaseCostTotal) || 0)
      : hasAmount(allocation?.unitCost)
        ? Math.max(0, Number(allocation.unitCost) || 0) * allocationQuantity
        : null;
    if (allocationTotal === null) return null;
    const allocated = Math.min(remaining, allocationQuantity);
    total += allocationTotal / allocationQuantity * allocated;
    remaining -= allocated;
    if (remaining <= 0) return Math.round((total + Number.EPSILON) * 100) / 100;
  }
  return null;
};

/** Value on-hand units at their recorded batch cost, then use product cost only
 * for any stock that has no surviving unit-level purchase record. */
export const getInventoryStockPurchaseValue = item => {
  const quantity = Math.max(0, Number(item?.stock) || 0);
  if (!quantity) return 0;
  const gstRate = Math.max(0, Number(item?.purchaseGstRate ?? item?.gstRate) || 0);
  let fallbackCost = hasAmount(item?.buyPrice)
    ? (item?.buyPriceIncludesGst === false
      ? getPurchaseCostBreakdown(item.buyPrice, gstRate, false).gross
      : Math.max(0, Number(item.buyPrice) || 0))
    : hasAmount(item?.buyCostBase)
      ? getPurchaseCostBreakdown(item.buyCostBase, gstRate, false).gross
      : hasAmount(item?.profitCostPerUnit) ? Math.max(0, Number(item.profitCostPerUnit) || 0) : 0;

  const units = Array.isArray(item?.units) ? item.units.slice(0, quantity) : [];
  const unitCost = unit => {
    const unitRate = Math.max(0, Number(unit?.purchaseGstRate ?? gstRate) || 0);
    if (hasAmount(unit?.purchaseCostEntered)) {
      return getPurchaseCostBreakdown(unit.purchaseCostEntered, unitRate, unit.purchaseCostIncludesGst !== false).gross;
    }
    if (hasAmount(unit?.purchaseCost)) return Math.max(0, Number(unit.purchaseCost) || 0);
    if (hasAmount(unit?.taxablePurchaseCost)) return getPurchaseCostBreakdown(unit.taxablePurchaseCost, unitRate, false).gross;
    return fallbackCost;
  };
  const trackedValue = units.reduce((sum, unit) => sum + unitCost(unit), 0);
  fallbackCost = Math.max(0, Number(fallbackCost) || 0);
  const untrackedQuantity = Math.max(0, quantity - units.length);
  return Math.round((trackedValue + untrackedQuantity * fallbackCost + Number.EPSILON) * 100) / 100;
};

const grossSavedCost = (item, quantity) => {
  if (hasAmount(item?.costOfGoods)) return Math.max(0, Number(item.costOfGoods) || 0);
  const rate = Math.max(0, Number(item?.purchaseGstRate) || 0);
  const units = item?.soldUnitRecords || [];
  if (units.length) {
    const sold = units.slice(0, quantity).reduce((sum, unit) => sum + unitGrossPurchaseCost(unit, item?.buyPrice, rate), 0);
    const fallback = item?.buyPriceIncludesGst === false
      ? getPurchaseCostBreakdown(item?.buyPrice || 0, rate, false).gross
      : Math.max(0, Number(item?.buyPrice) || 0);
    return sold + Math.max(0, quantity - Math.min(quantity, units.length)) * fallback;
  }
  if (hasAmount(item?.buyPrice)) {
    const entered = Number(item.buyPrice) || 0;
    return (item.buyPriceIncludesGst === false
      ? getPurchaseCostBreakdown(entered, rate, false).gross
      : Math.max(0, entered)) * quantity;
  }
  const savedTaxableCost = hasAmount(item?.profitCostOfGoods)
    ? Number(item.profitCostOfGoods)
    : hasAmount(item?.profitCostPerUnit)
      ? Number(item.profitCostPerUnit) * quantity
      : hasAmount(item?.buyCostBase)
        ? Number(item.buyCostBase) * quantity
        : null;
  return savedTaxableCost === null
    ? 0
    : getPurchaseCostBreakdown(savedTaxableCost, rate, false).gross;
};

// Use input tax credit only when the source purchase record says it was
// actually claimed. Missing legacy flags default to the full supplier-paid
// cost; no historical invoice or current stock price is changed.
export const getInvoiceItemProfitCostForProfit = (item, { marginScheme = false } = {}) => {
  const quantity = Math.max(0, Number(item?.qty) || 0);
  if (marginScheme) return getInvoiceItemProfitCost(item, { includePurchaseGst: true });

  // Older invoices can preserve exact sale-time purchase totals by supplier
  // allocation without copying them into costOfGoods. Use the allocations
  // only when they cover every sold unit and no line-level snapshot exists.
  const hasLineCostSnapshot = [item?.profitCostOfGoods, item?.profitCostPerUnit, item?.buyCostBase, item?.costOfGoods, item?.buyPrice]
    .some(value => hasAmount(value) && Number(value) > 0);
  const allocatedCost = getCompleteSupplierAllocationCost(item);
  if (!hasLineCostSnapshot && allocatedCost !== null) return allocatedCost;

  const units = item?.soldUnitRecords || [];
  if (units.length) {
    const sold = units.slice(0, quantity).reduce((sum, unit) => {
      const unitClaimsCredit = typeof unit?.inputTaxCreditClaimed === 'boolean'
        ? unit.inputTaxCreditClaimed
        : item?.inputTaxCreditClaimed === true;
      return sum + (unitClaimsCredit
        ? unitTaxablePurchaseCost(unit, item?.buyPrice, item?.profitCostPerUnit, item?.purchaseGstRate || 0)
        : unitGrossPurchaseCost(unit, item?.buyPrice, item?.purchaseGstRate || 0));
    }, 0);
    const fallbackClaimsCredit = item?.inputTaxCreditClaimed === true;
    const fallback = fallbackClaimsCredit
      ? unitTaxablePurchaseCost(null, item?.buyPrice, item?.buyCostBase ?? item?.profitCostPerUnit, item?.purchaseGstRate || 0)
      : (item?.buyPriceIncludesGst === false
        ? getPurchaseCostBreakdown(item?.buyPrice || 0, item?.purchaseGstRate || 0, false).gross
        : Math.max(0, Number(item?.buyPrice) || 0));
    return sold + Math.max(0, quantity - Math.min(quantity, units.length)) * fallback;
  }

  if (item?.inputTaxCreditClaimed === true) {
    // New snapshots carry an explicit taxable profit-cost. For legacy lines
    // with only costOfGoods, that field is the saved GST-inclusive purchase
    // total; derive its taxable portion only when the archived line says ITC
    // was claimed and records a purchase GST rate.
    if (hasAmount(item?.profitCostOfGoods) || hasAmount(item?.profitCostPerUnit) || hasAmount(item?.buyCostBase)) {
      return getInvoiceItemProfitCost(item);
    }
    if (hasAmount(item?.costOfGoods)) {
      const gross = Math.max(0, Number(item.costOfGoods) || 0);
      const rate = Math.max(0, Number(item?.purchaseGstRate) || 0);
      return rate > 0 ? getPurchaseCostBreakdown(gross, rate, true).taxable : gross;
    }
    if (hasAmount(item?.buyPrice)) {
      const entered = Math.max(0, Number(item.buyPrice) || 0);
      const rate = Math.max(0, Number(item?.purchaseGstRate) || 0);
      return item?.buyPriceIncludesGst === false
        ? entered * quantity
        : rate > 0
          ? getPurchaseCostBreakdown(entered, rate, true).taxable * quantity
          : entered * quantity;
    }
    return getInvoiceItemProfitCost(item);
  }
  return grossSavedCost(item, quantity);
};

export const countUniqueSupplierBills = bills => new Set((bills || []).map(getSupplierBillKey)).size;


// Calculates cost of goods sold from the exact units selected for a sale. Each
// supplier receipt stores its own landed unit cost, so later price changes do
// not rewrite the cost basis of older inventory.
export const getSupplierUnitCostBreakdown = ({
  units = [],
  selectedUnitIds = [],
  quantity = 0,
  fallbackUnitCost = 0,
  supplierId = '',
  supplierName = '',
  fallbackTaxableUnitCost = null,
  fallbackGstRate = 0,
  fallbackInputTaxCreditClaimed = false
} = {}) => {
  const count = Math.max(0, Math.floor(Number(quantity) || 0));
  const fallbackCost = Math.max(0, Number(fallbackUnitCost) || 0);
  const selectedIds = new Set((selectedUnitIds || []).map(String));
  const selectedUnits = (units || []).filter(unit => selectedIds.has(String(unit.id))).slice(0, count);
  const allocations = new Map();
  let totalCost = 0;
  let taxableCostTotal = 0;
  let profitCostTotal = 0;

  const addAllocation = (unit, unitCost) => {
    if (!unit?.supplierId) return;
    const id = String(unit.supplierId);
    const billId = String(unit.supplierBillId || '');
    const key = `${id}:${billId}`;
    const current = allocations.get(key) || {
      supplierId: id,
      supplierName: unit.supplierName || '',
      supplierBillId: billId,
      quantity: 0,
      purchaseCostTotal: 0
    };
    current.quantity += 1;
    current.purchaseCostTotal += unitCost;
    allocations.set(key, current);
  };

  selectedUnits.forEach(unit => {
    const storedCost = unit?.purchaseCost;
    const unitCost = storedCost !== undefined && storedCost !== null && storedCost !== '' && Number.isFinite(Number(storedCost))
      ? Math.max(0, Number(storedCost))
      : fallbackCost;
    totalCost += unitCost;
    taxableCostTotal += unitTaxablePurchaseCost(unit, unitCost, fallbackTaxableUnitCost, fallbackGstRate);
    const unitClaimsCredit = typeof unit?.inputTaxCreditClaimed === 'boolean'
      ? unit.inputTaxCreditClaimed
      : fallbackInputTaxCreditClaimed === true;
    profitCostTotal += unitClaimsCredit
      ? unitTaxablePurchaseCost(unit, unitCost, fallbackTaxableUnitCost, fallbackGstRate)
      : unitGrossPurchaseCost(unit, unitCost, fallbackGstRate);
    addAllocation(unit, unitCost);
  });

  const untrackedQuantity = Math.max(0, count - selectedUnits.length);
  totalCost += untrackedQuantity * fallbackCost;
  const fallbackTaxableCost = unitTaxablePurchaseCost(null, fallbackCost, fallbackTaxableUnitCost, fallbackGstRate);
  taxableCostTotal += untrackedQuantity * fallbackTaxableCost;
  const fallbackProfitCost = fallbackInputTaxCreditClaimed === true
    ? fallbackTaxableCost
    : fallbackCost > 0
      ? unitGrossPurchaseCost(null, fallbackCost, fallbackGstRate)
      : (fallbackTaxableUnitCost !== null && fallbackTaxableUnitCost !== undefined
        ? getPurchaseCostBreakdown(fallbackTaxableUnitCost, fallbackGstRate, false).gross
        : 0);
  profitCostTotal += untrackedQuantity * fallbackProfitCost;
  if (!allocations.size && supplierId) {
    allocations.set(String(supplierId), {
      supplierId: String(supplierId),
      supplierName: supplierName || '',
      supplierBillId: '',
      quantity: count,
      purchaseCostTotal: count * fallbackCost
    });
  }

  const supplierAllocations = [...allocations.values()].map(allocation => ({
    ...allocation,
    unitCost: allocation.quantity ? allocation.purchaseCostTotal / allocation.quantity : 0,
    purchaseCostTotal: Math.round((allocation.purchaseCostTotal + Number.EPSILON) * 100) / 100
  }));

  return {
    quantity: count,
    totalCost: Math.round((totalCost + Number.EPSILON) * 100) / 100,
    averageUnitCost: count ? totalCost / count : fallbackCost,
    taxableCostTotal: Math.round((taxableCostTotal + Number.EPSILON) * 100) / 100,
    profitCostTotal: Math.round((profitCostTotal + Number.EPSILON) * 100) / 100,
    averageTaxableUnitCost: count ? taxableCostTotal / count : fallbackTaxableCost,
    averageProfitCost: count ? profitCostTotal / count : (fallbackInputTaxCreditClaimed ? fallbackTaxableCost : fallbackCost),
    supplierAllocations,
    soldUnitRecords: selectedUnits.map(unit => {
      const storedCost = unit?.purchaseCost;
      const purchaseCost = storedCost !== undefined && storedCost !== null && storedCost !== '' && Number.isFinite(Number(storedCost))
        ? Math.max(0, Number(storedCost))
        : fallbackCost;
      return {
        identifier: String(unit.id || unit.imei || unit.barcode || unit.serialNumber || ''),
        imei: String(unit.imei || ''),
        imei1: String(unit.imei1 || ''),
        imei2: String(unit.imei2 || ''),
        barcode: String(unit.barcode || ''),
        serialNumber: String(unit.serialNumber || ''),
        supplierId: String(unit.supplierId || ''),
        supplierName: unit.supplierName || '',
        supplierBillId: String(unit.supplierBillId || ''),
        purchaseCost,
        purchaseCostEntered: unit.purchaseCostEntered,
        purchaseCostIncludesGst: unit.purchaseCostIncludesGst,
        purchaseGstRate: unit.purchaseGstRate,
        inputTaxCreditClaimed: typeof unit.inputTaxCreditClaimed === 'boolean' ? unit.inputTaxCreditClaimed : fallbackInputTaxCreditClaimed === true,
        taxablePurchaseCost: unit.taxablePurchaseCost,
        unitRecord: unit.unitRecord || null
      };
    }).filter(record => record.identifier),
    attributedQuantity: supplierAllocations.reduce((sum, allocation) => sum + allocation.quantity, 0),
    unattributedQuantity: Math.max(0, count - supplierAllocations.reduce((sum, allocation) => sum + allocation.quantity, 0))
  };
};


// Returns reduce supplier sell-through for the exact batch that was sold when a
// returned IMEI, serial or stock-unit barcode is available. Legacy returns with
// no unit identifier are deducted from the oldest recorded supplier allocation.
export const getNetSupplierAllocations = (line = {}, returnTransactions = []) => {
  const lineQuantity = Math.max(0, Number(line.qty || 0));
  // Legacy invoices can contain the same source allocation more than once.
  // Normalize those records for reporting and cap total attribution to the
  // sold line quantity, without mutating the saved invoice.
  let remainingQuantity = lineQuantity;
  const allocationMap = new Map();
  (line.supplierAllocations || []).forEach(source => {
    if (remainingQuantity <= 0) return;
    const sourceQuantity = Math.max(0, Number(source?.quantity || 0));
    if (!sourceQuantity) return;
    const quantity = Math.min(remainingQuantity, sourceQuantity);
    const sourceCost = hasAmount(source?.purchaseCostTotal)
      ? Math.max(0, Number(source.purchaseCostTotal) || 0) * quantity / sourceQuantity
      : Math.max(0, Number(source?.unitCost || 0)) * quantity;
    const supplierId = String(source?.supplierId || '');
    const supplierBillId = String(source?.supplierBillId || '');
    const key = `${supplierId}:${supplierBillId}`;
    const current = allocationMap.get(key) || {
      ...source,
      supplierId,
      supplierBillId,
      quantity: 0,
      purchaseCostTotal: 0
    };
    current.quantity += quantity;
    current.purchaseCostTotal += sourceCost;
    allocationMap.set(key, current);
    remainingQuantity -= quantity;
  });
  const allocations = [...allocationMap.values()];
  let unattributedQuantity = Math.min(remainingQuantity, Math.max(0, Number(
    line.unattributedSupplierQuantity ?? remainingQuantity
  ) || 0));
  const soldUnits = line.soldUnitRecords || [];
  let unassignedReturnCount = 0;

  const decrementAllocation = (supplierId, supplierBillId = '', returnedUnitCost) => {
    const exact = allocations.find(allocation => String(allocation.supplierId || '') === String(supplierId || '')
      && String(allocation.supplierBillId || '') === String(supplierBillId || '')
      && allocation.quantity > 0);
    const allocation = exact || allocations.find(item => String(item.supplierId || '') === String(supplierId || '') && item.quantity > 0);
    if (!allocation) return false;
    const previousQuantity = allocation.quantity;
    allocation.quantity = Math.max(0, previousQuantity - 1);
    const hasExactUnitCost = returnedUnitCost !== undefined && returnedUnitCost !== null
      && returnedUnitCost !== '' && Number.isFinite(Number(returnedUnitCost));
    if (hasExactUnitCost) {
      allocation.purchaseCostTotal = Math.round((Math.max(0, allocation.purchaseCostTotal - Math.max(0, Number(returnedUnitCost))) + Number.EPSILON) * 100) / 100;
    } else if (previousQuantity > 0) {
      // Older invoices may not retain a per-unit cost; approximate those at
      // the batch's remaining average cost.
      allocation.purchaseCostTotal *= allocation.quantity / previousQuantity;
    }
    return true;
  };

  (returnTransactions || []).filter(entry => entry?.status !== 'voided').forEach(entry => {
    const quantity = Math.max(0, Number(entry?.quantity || 0));
    const identifiers = [...new Set((entry?.returnedImeis || []).map(String))];
    let matchedReturns = 0;
    identifiers.forEach(identifier => {
      const unit = soldUnits.find(record => [
        record.identifier, record.imei, record.imei1, record.imei2, record.serialNumber, record.barcode
      ].some(value => value && String(value) === identifier));
      if (!unit) return;
      if (unit.supplierId && decrementAllocation(unit.supplierId, unit.supplierBillId, unit.purchaseCost)) matchedReturns += 1;
      else if (!unit.supplierId && unattributedQuantity > 0) {
        unattributedQuantity = Math.max(0, unattributedQuantity - 1);
        matchedReturns += 1;
      }
    });
    unassignedReturnCount += Math.max(0, quantity - matchedReturns);
  });

  allocations.forEach(allocation => {
    if (unassignedReturnCount <= 0) return;
    const removed = Math.min(allocation.quantity, unassignedReturnCount);
    const previousQuantity = allocation.quantity;
    allocation.quantity -= removed;
    if (previousQuantity > 0) allocation.purchaseCostTotal *= allocation.quantity / previousQuantity;
    unassignedReturnCount -= removed;
  });
  if (unassignedReturnCount > 0) {
    unattributedQuantity = Math.max(0, unattributedQuantity - unassignedReturnCount);
  }

  return {
    allocations: allocations.filter(allocation => allocation.quantity > 0),
    unattributedQuantity
  };
};

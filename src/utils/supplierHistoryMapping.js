import { getPurchaseCostBreakdown } from './gstPricing.js';
import { getProductSellingPrice } from './storefrontProductRules.js';

const canonicalTokens = value => {
  const expanded = String(value || '')
    .replace(/\(as-written[^)]*\)/gi, ' ')
    .toLowerCase()
    .replace(/\bswm\b/g, 'samsung washing machine')
    .replace(/\bspk\b/g, 'speaker')
    .replace(/\bmic\b/g, 'microphone')
    .replace(/\bcomp\b/g, 'computer')
    .replace(/\bmm\b/g, 'multimedia')
    .replace(/\bsing\b/g, 'singer')
    .replace(/\bcor\b/g, 'core')
    .replace(/\btype\s*-?\s*c\b/g, 'typec')
    .replace(/\bt\/c\b/g, 'typec')
    .replace(/\biphone\b|\biph\b/g, 'iphone')
    .replace(/\b3\s*in\s*1\b/g, '3in1')
    .replace(/\bcare\b|\boriginal\b|\bog\b/g, ' ');
  return new Set(expanded.replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean));
};

const tokenSimilarity = (left, right) => {
  const a = canonicalTokens(left);
  const b = canonicalTokens(right);
  if (!a.size || !b.size) return 0;
  const overlap = [...a].filter(token => b.has(token)).length;
  return overlap / (a.size + b.size - overlap);
};

const getLineCost = line => Number(line?.unitCostEntered ?? line?.unitCost ?? 0);
const getProductCost = product => Number(product?.buyCostEntered ?? product?.buyPrice ?? product?.buyCost ?? 0);
const hasSameCost = (line, product) => Math.abs(getLineCost(line) - getProductCost(product)) < 0.01;
const normalizeExactName = value => [...canonicalTokens(value)].sort().join(' ');

// A recorded retail rate on a completed sale is reliable evidence of the
// owner's selling price. Match by product ID first; allow exact normalized
// names only when the inventory name is unique.
const findRecordedSalePrice = (product, inventory, invoices = []) => {
  const normalizedName = normalizeExactName(product?.name);
  const uniqueName = normalizedName && inventory.filter(candidate =>
    normalizeExactName(candidate?.name) === normalizedName
  ).length === 1;
  const sales = [];
  invoices.forEach((invoice, invoiceIndex) => {
    if (/return|replacement|credit/i.test(String(invoice?.invoiceType || ''))) return;
    (invoice?.items || []).forEach((item, itemIndex) => {
      const itemId = String(item?.productId || item?.id || '');
      const matchesId = itemId && itemId === String(product?.id || '');
      const matchesName = uniqueName && normalizeExactName(item?.name || item?.productName) === normalizedName;
      if (!matchesId && !matchesName) return;
      const rate = Number(item?.rate ?? item?.sellPrice ?? item?.sellingPrice ?? 0);
      if (!Number.isFinite(rate) || rate <= 0) return;
      sales.push({
        rate,
        date: String(invoice?.date || ''),
        invoiceNo: String(invoice?.invoiceNo || ''),
        priceIncludesGst: typeof item?.priceIncludesGst === 'boolean'
          ? item.priceIncludesGst
          : invoice?.priceIncludesGst
      });
    });
  });
  sales.sort((a, b) => a.date.localeCompare(b.date) || a.invoiceNo.localeCompare(b.invoiceNo));
  return sales[sales.length - 1] || null;
};

/** Resolve a legacy bill line to one current product only when name/model and
 * the recorded unit purchase cost provide a unique, strong match. */
export const findHistoricalBillProductMatch = (line, inventory = []) => {
  const exactId = inventory.find(product => String(product.id) === String(line?.productId));
  if (exactId) return { product: exactId, confidence: 'existing-id' };

  // If a bill row has lost its old product ID, preserve a unique exact name
  // match even when the buy cost changed. A changed purchase rate is purchase
  // history; it should not discard the owner's existing selling price. If
  // duplicate names exist, use exact cost only to disambiguate the variants.
  const exactName = canonicalTokens(line?.productName);
  const exactNameCandidates = exactName.size
    ? inventory.filter(product => tokenSimilarity(line?.productName, product.name) === 1)
    : [];
  if (exactNameCandidates.length === 1 && (!getProductCost(exactNameCandidates[0]) || hasSameCost(line, exactNameCandidates[0]))) {
    return { product: exactNameCandidates[0], confidence: getProductCost(exactNameCandidates[0]) ? 'exact-name-and-cost' : 'unique-exact-name' };
  }
  const exactNameMatches = exactNameCandidates.filter(product => !getProductCost(product) || hasSameCost(line, product));
  if (exactNameMatches.length === 1) return { product: exactNameMatches[0], confidence: 'exact-name-and-cost' };
  if (exactNameCandidates.length) return null;

  // An admin may have linked a legacy bill by product name before the ID was
  // persisted. Treat that saved mapping as authoritative only when unique.
  const mappedName = String(line?.mappedProductName || '').trim().toLocaleLowerCase();
  if (mappedName) {
    const mappedMatches = inventory.filter(product => String(product.name || '').trim().toLocaleLowerCase() === mappedName);
    if (mappedMatches.length === 1) return { product: mappedMatches[0], confidence: 'saved-mapped-name' };
    const costMatches = mappedMatches.filter(product => hasSameCost(line, product));
    if (costMatches.length === 1) return { product: costMatches[0], confidence: 'saved-mapped-name-and-cost' };
  }

  const sourceName = String(line?.productName || '');
  const sourceCodes = new Set(sourceName.toLowerCase().match(/\b[a-z]{1,6}\d{2,}[a-z0-9]*\b/g) || []);
  const identityCandidates = inventory.map(product => {
    const name = [product.name, product.model, product.brand].filter(Boolean).join(' ');
    const productCodes = name.toLowerCase().match(/\b[a-z]{1,6}\d{2,}[a-z0-9]*\b/g) || [];
    const sharedCode = productCodes.some(code => sourceCodes.has(code));
    return { product, score: tokenSimilarity(sourceName, name), sharedCode, costMatch: hasSameCost(line, product) };
  });
  const codeMatches = identityCandidates.filter(candidate => candidate.sharedCode);
  if (codeMatches.length === 1) return { product: codeMatches[0].product, confidence: 'unique-code' };
  if (codeMatches.length > 1) {
    const exactCodeCostMatches = codeMatches.filter(candidate => candidate.costMatch);
    if (exactCodeCostMatches.length === 1) return { product: exactCodeCostMatches[0].product, confidence: 'unique-code-and-cost' };
    return null;
  }

  const ranked = identityCandidates.filter(candidate => candidate.costMatch).map(candidate => {
    const { product, score, sharedCode } = candidate;
    return { product, score, sharedCode };
  }).filter(candidate => candidate.sharedCode || candidate.score >= 0.5)
    .sort((a, b) => Number(b.sharedCode) - Number(a.sharedCode) || b.score - a.score);
  const first = ranked[0];
  const second = ranked[1];
  if (!first || (second && first.sharedCode === second.sharedCode && first.score - second.score < 0.15)) return null;
  return { product: first.product, confidence: first.sharedCode ? 'unique-code-and-cost' : 'unique-name-and-cost' };
};

export const suggestHistoricalBillProductMappings = (bill, inventory = []) => {
  const lines = bill?.lines || [];
  const candidatesByLine = lines.map(line => {
    const exactId = inventory.find(product => String(product.id) === String(line.productId));
    if (exactId) return { lineId: line.lineId, suggestions: [{ productId: exactId.id, name: exactId.name, score: 1, costMatch: hasSameCost(line, exactId), reason: 'Existing product ID' }], suggestedProductId: exactId.id, confidence: 'existing-id' };

    const ranked = inventory.map(product => {
      const score = tokenSimilarity(line.productName, [product.name, product.model, product.brand].filter(Boolean).join(' '));
      return { productId: product.id, name: product.name, score, costMatch: hasSameCost(line, product), stock: Number(product.stock || 0), buyCost: getProductCost(product) };
    }).sort((a, b) => Number(b.costMatch) - Number(a.costMatch) || b.score - a.score);
    const costCandidates = ranked.filter(item => item.costMatch);
    const first = costCandidates[0];
    const second = costCandidates[1];
    const exactName = first && tokenSimilarity(line.productName, first.name) === 1;
    const uniqueCostName = first && first.score >= 0.5 && (!second || first.score - second.score >= 0.15);
    const safeMatch = findHistoricalBillProductMatch(line, inventory);
    const suggestedProductId = safeMatch?.product.id || (exactName || uniqueCostName ? first.productId : '');
    return {
      lineId: line.lineId,
      suggestions: ranked.slice(0, 5),
      suggestedProductId,
      confidence: exactName ? 'exact-name-and-cost' : safeMatch?.confidence === 'unique-code-and-cost' ? 'unique-code-and-cost' : safeMatch?.confidence === 'unique-name-and-cost' ? 'unique-name-and-cost' : uniqueCostName ? 'unique-name-and-cost' : 'review-required'
    };
  });

  // A bill can contain different variants with the same cost. Do not preselect
  // the same inventory product for multiple distinct source lines.
  const suggestedGroups = new Map();
  candidatesByLine.filter(item => item.suggestedProductId).forEach(item => {
    const key = String(item.suggestedProductId);
    suggestedGroups.set(key, [...(suggestedGroups.get(key) || []), item]);
  });
  suggestedGroups.forEach(group => {
    if (group.length < 2) return;
    group.forEach(item => {
      item.suggestedProductId = '';
      item.confidence = 'review-required';
    });
  });
  return candidatesByLine;
};

/**
 * Attach already-recorded purchase history to existing products. This helper
 * deliberately changes only supplier identity/history fields and line links;
 * it never changes stock, current prices, GST, payments, invoice totals, or sales.
 */
export const mapHistoricalSupplierBillLines = ({ inventory = [], suppliers = [], supplierId, billId, productByLineId = {} } = {}) => {
  const supplier = suppliers.find(item => String(item.id) === String(supplierId));
  if (!supplier) throw new Error('Supplier record was not found.');
  const bill = (supplier.purchaseBills || []).find(item => String(item.id) === String(billId));
  if (!bill) throw new Error('Supplier bill was not found.');
  const mappedLines = (bill.lines || []).filter(line => productByLineId[line.lineId]);
  const productIds = mappedLines.map(line => String(productByLineId[line.lineId]));
  if (!mappedLines.length) throw new Error('Choose at least one existing inventory product to map.');
  if (productIds.some(id => !inventory.some(product => String(product.id) === id))) throw new Error('A selected inventory product no longer exists. Refresh and review the mappings.');

  const lineByProductId = new Map();
  mappedLines.forEach(line => {
    const productId = String(productByLineId[line.lineId]);
    lineByProductId.set(productId, [...(lineByProductId.get(productId) || []), line]);
  });

  const nextInventory = inventory.map(product => {
    const sourceLines = lineByProductId.get(String(product.id));
    if (!sourceLines?.length) return product;
    const additions = sourceLines.map(line => ({
      supplierId: String(supplier.id),
      supplierName: supplier.name || '',
      billId: String(bill.id),
      invoiceNumber: bill.invoiceNumber || '',
      date: bill.date || '',
      quantity: Number(line.quantity || 0),
      unitCost: Number(line.unitCost ?? line.unitCostEntered ?? 0),
      unitCostEntered: Number(line.unitCostEntered ?? line.unitCost ?? 0),
      unitCostIncludesGst: Boolean(line.unitCostIncludesGst),
      gstRate: Number(line.gstRate || 0),
      historyOnly: true,
      source: 'historical-bill-mapping',
      sourceLineId: String(line.lineId || '')
    }));
    const nextPurchases = [...(product.supplierPurchases || []).filter(source =>
      !(String(source.billId || '') === String(bill.id) && additions.some(entry => String(entry.sourceLineId) === String(source.sourceLineId)))
    ), ...additions];
    return {
      ...product,
      supplierPurchases: nextPurchases
    };
  });

  const nextSuppliers = suppliers.map(record => String(record.id) !== String(supplier.id) ? record : {
    ...record,
    purchaseBills: (record.purchaseBills || []).map(existingBill => String(existingBill.id) !== String(bill.id) ? existingBill : {
      ...existingBill,
      lines: (existingBill.lines || []).map(line => {
        const productId = productByLineId[line.lineId];
        if (!productId) return line;
        const product = inventory.find(item => String(item.id) === String(productId));
        return {
          ...line,
          ...(line.productId !== productId ? { previousProductId: line.productId || '' } : {}),
          productId: String(productId),
          mappedProductName: product?.name || '',
          productMappingStatus: 'mapped'
        };
      })
    })
  });
  return { inventory: nextInventory, suppliers: nextSuppliers, mappedCount: mappedLines.length };
};

/** Safely reconcile legacy supplier references when their old product IDs are
 * missing. Only unique name/code + exact-cost matches are attached, and the
 * mapping helper preserves the old ID without changing stock or transactions. */
export const autoMapHistoricalSupplierBillLines = ({ inventory = [], suppliers = [] } = {}) => {
  let nextInventory = inventory;
  let nextSuppliers = suppliers;
  let mappedCount = 0;
  (suppliers || []).forEach(supplier => (supplier.purchaseBills || []).forEach(bill => {
    const lines = bill.lines || [];
    if (!lines.length) return;
    const choices = {};
    lines.forEach(line => {
      const currentProduct = inventory.find(product => String(product.id) === String(line.productId));
      const purchaseAlreadyLinked = currentProduct?.supplierPurchases?.some(purchase =>
        String(purchase.billId || '') === String(bill.id)
        && String(purchase.sourceLineId || '') === String(line.lineId || '')
      );
      if (currentProduct && purchaseAlreadyLinked) return;
      const match = currentProduct
        ? { product: currentProduct, confidence: 'existing-id' }
        : findHistoricalBillProductMatch(line, inventory);
      if (match) choices[line.lineId] = String(match.product.id);
    });
    if (!Object.keys(choices).length) return;
    try {
      const result = mapHistoricalSupplierBillLines({ inventory: nextInventory, suppliers: nextSuppliers, supplierId: supplier.id, billId: bill.id, productByLineId: choices });
      nextInventory = result.inventory;
      nextSuppliers = result.suppliers;
      mappedCount += result.mappedCount;
    } catch {
      // Leave this bill unchanged if its supplier or product changed mid-load.
    }
  }));
  return { inventory: nextInventory, suppliers: nextSuppliers, mappedCount };
};

const normalizeRecoveryName = value => String(value || '')
  .toLowerCase()
  .replace(/\bswm\b/g, 'samsung washing machine')
  .replace(/\bspk\b/g, 'speaker')
  .replace(/\bmic\b/g, 'microphone')
  .replace(/[^a-z0-9]+/g, ' ')
  .trim()
  .replace(/\s+/g, ' ');

const recoveryNameSimilarity = (left, right) => {
  const a = normalizeRecoveryName(left);
  const b = normalizeRecoveryName(right);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let row = 1; row <= a.length; row += 1) {
    let diagonal = previous[0];
    previous[0] = row;
    for (let column = 1; column <= b.length; column += 1) {
      const above = previous[column];
      previous[column] = Math.min(previous[column] + 1, previous[column - 1] + 1, diagonal + (a[row - 1] === b[column - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return 1 - previous[b.length] / Math.max(a.length, b.length);
};

const recoveryCategory = value => {
  const name = String(value || '').toLowerCase();
  if (/\b(tv|television|led|oled)\b/.test(name)) return 'Televisions';
  if (/\b(washing machine|refrigerator|fridge|air conditioner|microwave|cooler|stove|cooker|geyser|heater|iron|mixer|fan)\b/.test(name)) return 'Home Appliances';
  if (/\b(iphone|smartphone|mobile|oneplus|redmi|xiaomi|vivo|oppo|realme|samsung)\b/.test(name)) return 'Smartphones & 5G';
  if (/\b(charger|cable|earbud|earphone|headphone|power bank|adapter)\b/.test(name)) return 'Accessories';
  return 'General';
};

const recoveryId = value => String(value || '').replace(/[^a-z0-9_-]/gi, '').slice(-40) || 'line';

/** Convert still-unlinked saved bill lines into inventory exactly once. Only
 * exact-name sales after the receipt date are deducted and linked. The new
 * item stays unpublished with no assumed retail price until an admin sets it.
 */
export const recoverUnlinkedHistoricalSupplierLines = ({ inventory = [], suppliers = [], invoices = [] } = {}) => {
  let nextInventory = inventory;
  let nextSuppliers = suppliers;
  let nextInvoices = invoices;
  let createdCount = 0;
  let linkedSalesCount = 0;
  let stockAdjustedCount = 0;
  let restoredSellingPriceCount = 0;

  for (const supplier of [...nextSuppliers]) {
    for (const bill of [...(supplier.purchaseBills || [])]) {
      // Resolve legacy references on every load. If an exact product and cost
      // match exists, attach the receipt to it; otherwise recovery below makes
      // a separate inventory item for this bill line.
      const repairs = {};
      for (const line of bill.lines || []) {
        if (nextInventory.some(product => String(product.id) === String(line.productId || ''))) continue;
        const match = findHistoricalBillProductMatch(line, nextInventory);
        if (match) repairs[line.lineId] = String(match.product.id);
      }
      if (Object.keys(repairs).length) {
        const result = mapHistoricalSupplierBillLines({ inventory: nextInventory, suppliers: nextSuppliers, supplierId: supplier.id, billId: bill.id, productByLineId: repairs });
        nextInventory = result.inventory;
        nextSuppliers = result.suppliers;
      }
      const currentSupplier = nextSuppliers.find(record => String(record.id) === String(supplier.id)) || supplier;
      const currentBill = (currentSupplier.purchaseBills || []).find(record => String(record.id) === String(bill.id)) || bill;
      const lines = currentBill.lines || [];
      const pending = lines.filter(line => !nextInventory.some(product => String(product.id) === String(line.productId || '')));
      if (!pending.length) continue;
      const nameCounts = new Map();
      pending.forEach(line => {
        const name = normalizeRecoveryName(line.productName);
        nameCounts.set(name, (nameCounts.get(name) || 0) + 1);
      });
      const recovered = new Map();
      const claimedSales = new Set();
      for (const [lineIndex, line] of pending.entries()) {
        const quantity = Math.max(0, Math.floor(Number(line.quantity) || 0));
        const unitCost = getLineCost(line);
        const productName = String(line.productName || '').trim();
        if (!quantity || !productName || !Number.isFinite(unitCost) || unitCost <= 0) continue;
        const lineId = String(line.lineId || `line-${lineIndex + 1}`);
        const productId = `REC-${recoveryId(bill.id)}-${recoveryId(lineId)}`;
        if (nextInventory.some(product => String(product.id) === productId)) {
          recovered.set(lineId, productId);
          continue;
        }
        const normalizedName = normalizeRecoveryName(productName);
        const sales = [];
        let remainingStock = quantity;
        if (nameCounts.get(normalizedName) === 1) {
          nextInvoices.forEach((invoice, invoiceIndex) => {
            if (String(invoice.date || '').slice(0, 10) < String(bill.date || '').slice(0, 10)) return;
            (invoice.items || []).forEach((item, itemIndex) => {
              const salesKey = `${invoiceIndex}:${itemIndex}`;
              if (claimedSales.has(salesKey) || (item.supplierAllocations || []).length || item.supplierBillId
              || recoveryNameSimilarity(item.name || item.productName, productName) < 0.9 || remainingStock <= 0) return;
              const sold = Math.max(0, Math.floor(Number(item.qty || item.quantity) || 0));
              const linkedQty = Math.min(sold, remainingStock);
              if (!linkedQty) return;
              sales.push({ invoiceIndex, itemIndex, salesKey, quantity: linkedQty });
              claimedSales.add(salesKey);
              remainingStock -= linkedQty;
            });
          });
        }
        const gstRate = Math.max(0, Number(line.gstRate) || 0);
        const includesGst = Boolean(line.unitCostIncludesGst);
        const cost = getPurchaseCostBreakdown(unitCost, gstRate, includesGst);
        const barcodeFor = unitIndex => `ALZ-${recoveryId(bill.id).slice(-8)}-${recoveryId(lineId).slice(-8)}-${unitIndex + 1}`;
        const barcodes = Array.from({ length: quantity }, (_, unitIndex) => barcodeFor(unitIndex));
        let soldUnitsAdded = 0;
        const units = barcodes.map((barcode, unitIndex) => {
          const sale = sales.find(candidate => {
            const start = sales.slice(0, sales.indexOf(candidate)).reduce((sum, match) => sum + match.quantity, 0);
            return unitIndex >= start && unitIndex < start + candidate.quantity;
          });
          const inSale = Boolean(sale);
          if (inSale) soldUnitsAdded += 1;
          return {
            unitId: `UNIT-${recoveryId(bill.id)}-${recoveryId(lineId)}-${unitIndex + 1}`,
            barcode,
            rack: line.rack || 'R-01', bin: line.bin || 'B-01',
            status: inSale ? 'Sold' : 'In Stock',
            ...(inSale ? { soldInvoiceNo: nextInvoices[sale.invoiceIndex]?.invoiceNo || '' } : {}),
            supplierId: String(supplier.id), supplierName: supplier.name || '', supplierBillId: String(bill.id),
            purchaseCost: cost.gross, purchaseCostEntered: unitCost,
            purchaseCostIncludesGst: includesGst, purchaseGstRate: gstRate,
            receivedDate: bill.date || ''
          };
        });
        const product = {
          id: productId, name: productName, brand: String(line.brand || productName.split(/\s+/)[0] || 'General'),
          category: recoveryCategory(productName), hsn: String(line.hsn || ''), gstRate, isGst: gstRate > 0,
          buyPrice: cost.gross, buyCostEntered: unitCost, buyCostBase: cost.taxable, buyCostGst: cost.gst,
          buyPriceIncludesGst: includesGst, sellPrice: 0, sellPriceIncludesGst: true, needsSellingPrice: true,
          stock: remainingStock, lowStockThreshold: 2, rack: line.rack || 'R-01', bin: line.bin || 'B-01',
          locations: remainingStock ? [{ rack: line.rack || 'R-01', bin: line.bin || 'B-01', qty: remainingStock }] : [],
          units, imeis: [], serialNumbers: [], barcodes, barcode: barcodes[0] || '', codeFormat: 'both',
          qrValue: `https://alzino.shop/?product=${encodeURIComponent(productId)}&addToCart=1`,
          supplierId: String(supplier.id), supplierName: supplier.name || '', receivedDate: bill.date || '',
          status: 'Active', isPublished: false,
          supplierPurchases: [{
            supplierId: String(supplier.id), supplierName: supplier.name || '',
            supplierProductName: line.supplierProductName || productName,
            billId: String(bill.id), invoiceNumber: bill.invoiceNumber || '', date: bill.date || '',
            quantity, unitCost: cost.gross, unitCostEntered: unitCost, unitCostIncludesGst: includesGst,
            gstRate, sourceLineId: lineId, source: 'automatic-historical-bill-recovery',
            reconciledSoldQuantity: soldUnitsAdded
          }]
        };
        nextInventory = [product, ...nextInventory];
        recovered.set(lineId, productId);
        createdCount += 1;
        linkedSalesCount += sales.length;
        nextInvoices = nextInvoices.map((invoice, invoiceIndex) => {
          const invoiceSales = sales.filter(sale => sale.invoiceIndex === invoiceIndex);
          if (!invoiceSales.length) return invoice;
          return {
            ...invoice,
            items: (invoice.items || []).map((item, itemIndex) => {
              const sale = invoiceSales.find(row => row.itemIndex === itemIndex);
              if (!sale) return item;
              const priorAllocations = Array.isArray(item.supplierAllocations) ? item.supplierAllocations : [];
              return {
                ...item,
                ...(item.id && String(item.id) !== productId ? { previousProductId: String(item.id) } : {}),
                id: productId, productId, supplierBillId: String(bill.id),
                supplierAllocations: [...priorAllocations, {
                  supplierId: String(supplier.id), supplierName: supplier.name || '',
                  supplierBillId: String(bill.id), quantity: sale.quantity
                }]
              };
            })
          };
        });
      }
      if (!recovered.size) continue;
      nextSuppliers = nextSuppliers.map(record => String(record.id) !== String(supplier.id) ? record : {
        ...record,
        purchaseBills: (record.purchaseBills || []).map(existingBill => String(existingBill.id) !== String(bill.id) ? existingBill : {
          ...existingBill,
          lines: (existingBill.lines || []).map(existingLine => {
            const productId = recovered.get(String(existingLine.lineId || ''));
            return productId ? {
              ...existingLine, productId, mappedProductName: nextInventory.find(product => String(product.id) === productId)?.name || existingLine.productName,
              productMappingStatus: 'mapped', inventoryRecovery: 'created'
            } : existingLine;
          })
        })
      });
    }
  }

  // A previous deployment may already have created the product and linked the
  // bill line, while a misspelled sales description prevented exact-name sale
  // attribution. Reconcile those recovered rows once the product exists.
  for (const supplier of nextSuppliers) {
    for (const bill of supplier.purchaseBills || []) {
      for (const line of bill.lines || []) {
        const productId = String(line.productId || '');
        const productIndex = nextInventory.findIndex(product => String(product.id) === productId
          && (product.supplierPurchases || []).some(purchase => String(purchase.billId || '') === String(bill.id)));
        if (productIndex < 0) continue;
        const product = nextInventory[productIndex];
        const quantity = Math.max(0, Math.floor(Number(line.quantity) || 0));
        if (!quantity) continue;
        const saleRows = [];
        let alreadyAllocated = 0;
        const available = Math.max(0, quantity - (product.units || []).filter(unit => String(unit.supplierBillId || '') === String(bill.id)
          && String(unit.status || '').toLowerCase() === 'sold').length);
        let remaining = available;
        nextInvoices.forEach((invoice, invoiceIndex) => {
          if (String(invoice.date || '').slice(0, 10) < String(bill.date || '').slice(0, 10)) return;
          (invoice.items || []).forEach((item, itemIndex) => {
            const allocations = Array.isArray(item.supplierAllocations) ? item.supplierAllocations : [];
            const existingForBill = allocations.filter(allocation => String(allocation.supplierBillId || '') === String(bill.id));
            alreadyAllocated += existingForBill.reduce((sum, allocation) => sum + Math.max(0, Number(allocation.quantity) || 0), 0);
            if (remaining <= 0 || (item.supplierBillId && String(item.supplierBillId) !== String(bill.id))
              || (allocations.length && !existingForBill.length)
              || recoveryNameSimilarity(item.name || item.productName, line.productName) < 0.9) return;
            const sold = Math.max(0, Math.floor(Number(item.qty || item.quantity) || 0));
            const alreadyOnThisLine = existingForBill.reduce((sum, allocation) => sum + Math.max(0, Number(allocation.quantity) || 0), 0);
            const linkedQty = Math.min(Math.max(0, sold - alreadyOnThisLine), remaining);
            if (!linkedQty) return;
            saleRows.push({ invoiceIndex, itemIndex, quantity: linkedQty });
            remaining -= linkedQty;
          });
        });
        const newlyLinked = saleRows.reduce((sum, sale) => sum + sale.quantity, 0);
        const soldQuantity = Math.min(quantity, alreadyAllocated + newlyLinked);
        const remainingStock = Math.max(0, quantity - soldQuantity);
        const priorSoldUnits = (product.units || []).filter(unit => String(unit.supplierBillId || '') === String(bill.id)
          && String(unit.status || '').toLowerCase() === 'sold').length;
        let markSold = Math.max(0, soldQuantity - priorSoldUnits);
        const units = (product.units || []).map(unit => {
          if (String(unit.supplierBillId || '') !== String(bill.id) || markSold <= 0
            || String(unit.status || '').toLowerCase() !== 'in stock') return unit;
          markSold -= 1;
          return { ...unit, status: 'Sold' };
        });
        const previouslyReconciled = Math.max(0, Math.floor(Number((product.supplierPurchases || [])
          .filter(purchase => String(purchase.billId || '') === String(bill.id))
          .reduce((sum, purchase) => sum + (Number(purchase.reconciledSoldQuantity) || 0), 0)) || 0));
        const newlyAccountedSold = Math.max(0, soldQuantity - previouslyReconciled);
        const nextPurchases = (product.supplierPurchases || []).map(purchase =>
          String(purchase.billId || '') === String(bill.id)
            ? { ...purchase, reconciledSoldQuantity: soldQuantity }
            : purchase);
        const billPurchases = (product.supplierPurchases || []).filter(purchase => String(purchase.billId || '') === String(bill.id));
        const isRecoveredProduct = billPurchases.some(purchase => purchase.source === 'automatic-historical-bill-recovery');
        const reconciledStock = isRecoveredProduct
          ? remainingStock
          : Math.max(0, Number(product.stock || 0) - newlyAccountedSold);
        const nextProduct = {
          ...product,
          stock: reconciledStock,
          supplierPurchases: nextPurchases,
          units,
          locations: (product.locations || []).map(location => ({ ...location, qty: reconciledStock })),
          ...(reconciledStock > 0 && product.status === 'Sold' ? { status: 'Active' } : {})
        };
        const reconciliationChanged = soldQuantity !== previouslyReconciled;
        if (reconciledStock !== Number(product.stock || 0) || newlyLinked || reconciliationChanged || units.some((unit, index) => unit !== product.units?.[index])) {
          nextInventory = nextInventory.map((item, index) => index === productIndex ? nextProduct : item);
          if (reconciledStock !== Number(product.stock || 0) || reconciliationChanged || units.some((unit, index) => unit !== product.units?.[index])) stockAdjustedCount += 1;
        }
        if (newlyLinked) {
          nextInvoices = nextInvoices.map((invoice, invoiceIndex) => {
            const rows = saleRows.filter(sale => sale.invoiceIndex === invoiceIndex);
            if (!rows.length) return invoice;
            return {
              ...invoice,
              items: (invoice.items || []).map((item, itemIndex) => {
                const sale = rows.find(candidate => candidate.itemIndex === itemIndex);
                if (!sale) return item;
                const allocations = Array.isArray(item.supplierAllocations) ? item.supplierAllocations : [];
                return {
                  ...item,
                  ...(item.id && String(item.id) !== productId ? { previousProductId: String(item.id) } : {}),
                  id: productId, productId, supplierBillId: String(bill.id),
                  supplierAllocations: [...allocations, {
                    supplierId: String(supplier.id), supplierName: supplier.name || '',
                    supplierBillId: String(bill.id), quantity: sale.quantity
                  }]
                };
              })
            };
          });
          linkedSalesCount += newlyLinked;
        }
      }
    }
  }

  // Supplier recovery can leave either a new REC-* row or an existing
  // inventory row without its retail price. Prefer the owner's saved price on
  // a uniquely identified inventory match. If no such row exists, a recorded
  // sale rate for the same product is evidence of the price actually used.
  // Never infer a retail price from supplier cost, MRP, or stock.
  nextInventory = nextInventory.map(product => {
    if (getProductSellingPrice(product) > 0) return product;

    const billLine = nextSuppliers.flatMap(record => record.purchaseBills || [])
      .flatMap(bill => bill.lines || [])
      .find(line => String(line.productId || '') === String(product.id));
    if (!billLine) return product;

    const candidates = nextInventory.filter(candidate => candidate.id !== product.id && getProductSellingPrice(candidate) > 0);
    const match = findHistoricalBillProductMatch({
      ...billLine,
      productId: '',
      productName: billLine.productName || product.name
    }, candidates);
    // A changing supplier rate must not merge stock records, but it also
    // should not erase the owner's retail price for the same uniquely named
    // product. This fallback copies only the retail fields and never changes
    // supplier cost or stock linkage.
    const exactPricedNameMatches = candidates.filter(candidate => tokenSimilarity(
      billLine.productName || product.name,
      candidate.name
    ) === 1);
    const priceSource = match?.product || (exactPricedNameMatches.length === 1 ? exactPricedNameMatches[0] : null);
    const recordedSale = priceSource ? null : findRecordedSalePrice(product, nextInventory, nextInvoices);
    const recoveredPrice = priceSource ? getProductSellingPrice(priceSource) : recordedSale?.rate;
    if (!(recoveredPrice > 0)) return product;

    restoredSellingPriceCount += 1;
    return {
      ...product,
      sellPrice: recoveredPrice,
      sellPriceIncludesGst: typeof priceSource?.sellPriceIncludesGst === 'boolean'
        ? priceSource.sellPriceIncludesGst
        : typeof recordedSale?.priceIncludesGst === 'boolean'
          ? recordedSale.priceIncludesGst
          : product.sellPriceIncludesGst,
      ...(recordedSale?.invoiceNo ? { sellingPriceRecoveredFromInvoice: recordedSale.invoiceNo } : {}),
      needsSellingPrice: false
    };
  });

  return { inventory: nextInventory, suppliers: nextSuppliers, invoices: nextInvoices, createdCount, linkedSalesCount, stockAdjustedCount, restoredSellingPriceCount };
};

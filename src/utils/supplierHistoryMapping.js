const canonicalTokens = value => {
  const expanded = String(value || '')
    .replace(/\(as-written[^)]*\)/gi, ' ')
    .toLowerCase()
    .replace(/\bswm\b/g, 'samsung washing machine')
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
    const suggestedProductId = exactName || uniqueCostName ? first.productId : '';
    return {
      lineId: line.lineId,
      suggestions: ranked.slice(0, 5),
      suggestedProductId,
      confidence: exactName ? 'exact-name-and-cost' : uniqueCostName ? 'unique-name-and-cost' : 'review-required'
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

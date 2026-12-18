import test from 'node:test';
import assert from 'node:assert/strict';
import { autoMapHistoricalSupplierBillLines, findHistoricalBillProductMatch, mapHistoricalSupplierBillLines, recoverUnlinkedHistoricalSupplierLines, suggestHistoricalBillProductMappings } from '../src/utils/supplierHistoryMapping.js';

test('suggestions prefer existing product identity and only auto-select a unique name plus exact cost', () => {
  const inventory = [
    { id: 'P1', name: 'NAYRA N-CH 888 TYPE-C CHARGER', buyCostEntered: 130, stock: 4 },
    { id: 'P2', name: 'Samsung Washing Machine 7kg', buyCostEntered: 15000, stock: 1 }
  ];
  const bill = { lines: [
    { lineId: 'L1', productId: 'P1', productName: 'Old description', unitCostEntered: 130 },
    { lineId: 'L2', productId: 'TEMP', productName: 'SWM 7kg', unitCostEntered: 15000 }
  ] };
  const suggestions = suggestHistoricalBillProductMappings(bill, inventory);
  assert.equal(suggestions[0].suggestedProductId, 'P1');
  assert.equal(suggestions[0].confidence, 'existing-id');
  assert.equal(suggestions[1].suggestedProductId, 'P2');
  assert.equal(suggestions[1].confidence, 'exact-name-and-cost');
});

test('ambiguous cost and name candidates are left for review', () => {
  const inventory = [
    { id: 'P1', name: 'NAYRA N-DC 127 V8 Cable', buyCostEntered: 35 },
    { id: 'P2', name: 'NAYRA N-DC 129 V8 Cable', buyCostEntered: 35 }
  ];
  const suggestions = suggestHistoricalBillProductMappings({ lines: [
    { lineId: 'L1', productId: 'TEMP', productName: 'NAYRA NDC Cable V8', unitCostEntered: 35 }
  ] }, inventory);
  assert.equal(suggestions[0].suggestedProductId, '');
  assert.equal(suggestions[0].confidence, 'review-required');
});

test('legacy names resolve only to a unique product with the same recorded buy cost', () => {
  const inventory = [
    { id: 'P1', name: 'Computer Multimedia Speaker Tower Fighter Core Microphone', buyCostEntered: 5490, stock: 2 },
    { id: 'P2', name: 'GS1039 GAS STOVE PEARLS 2B SS AUTO', buyCostEntered: 3490, stock: 1 },
    { id: 'P3', name: 'GS1039 GAS STOVE PEARLS 2B SS AUTO', buyCostEntered: 3490, stock: 3 }
  ];
  assert.equal(findHistoricalBillProductMatch({ productId: 'OLD', productName: 'COMP MM SPK SING TOWER FIGHTER COR MIC', unitCostEntered: 5490 }, inventory)?.product.id, 'P1');
  assert.equal(findHistoricalBillProductMatch({ productId: 'OLD', productName: 'GS1039 GAS STOVE PEARLS 2B SS AUTO', unitCostEntered: 3490 }, inventory), null);
  assert.equal(findHistoricalBillProductMatch({ productId: 'OLD', productName: 'COMP MM SPK SING TOWER FIGHTER COR MIC', unitCostEntered: 5390 }, inventory), null);
});

test('automatic history reconciliation preserves quantities and ignores ambiguous or cost-mismatched items', () => {
  const inventory = [
    { id: 'P1', name: 'SAMSUNG WASHING MACHINE SWM 7KG', buyCostEntered: 15000, stock: 1, supplierPurchases: [] },
    { id: 'P2', name: 'Cable NDC 127 V8', buyCostEntered: 35, stock: 4 },
    { id: 'P3', name: 'Cable NDC 129 V8', buyCostEntered: 35, stock: 5 }
  ];
  const suppliers = [{ id: 'S1', name: 'PM Telecom', purchaseBills: [{ id: 'B1', lines: [
    { lineId: 'L1', productId: 'OLD', productName: 'SWM 7KG', quantity: 4, unitCostEntered: 15000, totalAmount: 60000 },
    { lineId: 'L2', productId: 'OLD2', productName: 'NDC V8 Cable', quantity: 2, unitCostEntered: 35, totalAmount: 70 }
  ] }] }];
  const result = autoMapHistoricalSupplierBillLines({ inventory, suppliers });
  assert.equal(result.mappedCount, 1);
  assert.equal(result.suppliers[0].purchaseBills[0].lines[0].productId, 'P1');
  assert.equal(result.suppliers[0].purchaseBills[0].lines[1].productId, 'OLD2');
  assert.equal(result.inventory[0].stock, 1);
  assert.equal(result.inventory[0].supplierPurchases[0].historyOnly, true);
  assert.deepEqual(inventory[0].supplierPurchases, []);
});

test('automatic history mapping links a unique exact product name without a saved inventory cost', () => {
  const inventory = [{ id: 'MANUAL-1', name: 'Butterfly Rhino 500W', stock: 4, buyCostEntered: 0, supplierPurchases: [], units: [] }];
  const suppliers = [{ id: 'S1', name: 'Vijay Enterprises', purchaseBills: [{ id: 'B37', date: '2026-12-10', lines: [
    { lineId: 'L1', productId: 'OLD-ID', productName: 'Butterfly Rhino 500W', quantity: 4, unitCostEntered: 2150 }
  ] }] }];
  const invoices = [1, 2].map(number => ({ invoiceNo: `ALZ-${number}`, date: '2026-12-13', grandTotal: 2400, items: [
    { id: `OLD-SALE-${number}`, name: 'Btterfly Rhino 500W', qty: 1, rate: 2400 }
  ] }));

  const mapped = autoMapHistoricalSupplierBillLines({ inventory, suppliers });
  assert.equal(mapped.mappedCount, 1);
  assert.equal(mapped.suppliers[0].purchaseBills[0].lines[0].productId, 'MANUAL-1');
  const result = recoverUnlinkedHistoricalSupplierLines({ ...mapped, invoices });
  assert.equal(result.inventory[0].stock, 2);
  assert.equal(result.linkedSalesCount, 2);
  assert.equal(result.invoices[0].items[0].productId, 'MANUAL-1');
  assert.equal(result.invoices[0].grandTotal, 2400);
});

test('a same-name item with a different known buy cost remains a separate inventory item', () => {
  const inventory = [{ id: 'OLD', name: 'Vijay Mixer 750W', buyCostEntered: 2100, stock: 3, supplierPurchases: [] }];
  const suppliers = [{ id: 'S1', name: 'Vijay Enterprises', purchaseBills: [{ id: 'B1', date: '2026-12-10', lines: [
    { lineId: 'L1', productId: 'STALE', productName: 'Vijay Mixer 750W', quantity: 2, unitCostEntered: 2300 }
  ] }] }];
  const result = recoverUnlinkedHistoricalSupplierLines({ inventory, suppliers, invoices: [] });

  assert.equal(result.createdCount, 1);
  assert.equal(result.inventory.length, 2);
  assert.equal(result.inventory[0].name, 'Vijay Mixer 750W');
  assert.equal(result.inventory[0].buyCostEntered, 2300);
  assert.equal(result.inventory[0].stock, 2);
  assert.equal(result.suppliers[0].purchaseBills[0].lines[0].productId, result.inventory[0].id);
  assert.equal(result.inventory[1].stock, 3);
});
test('automatic history mapping adds a missing supplier link to an existing product ID', () => {
  const inventory = [{ id: 'P1', name: 'Butterfly Rhino 500W', stock: 4, supplierPurchases: [], units: [] }];
  const suppliers = [{ id: 'S1', name: 'Vijay Enterprises', purchaseBills: [{ id: 'B37', date: '2026-12-10', lines: [
    { lineId: 'L1', productId: 'P1', productName: 'Butterfly Rhino 500W', quantity: 4, unitCostEntered: 2150 }
  ] }] }];
  const invoices = [1, 2].map(number => ({ date: '2026-12-13', grandTotal: 2400, items: [
    { id: 'P1', name: 'Butterfly Rhino 500W', qty: 1, rate: 2400 }
  ] }));

  const mapped = autoMapHistoricalSupplierBillLines({ inventory, suppliers });
  assert.equal(mapped.mappedCount, 1);
  assert.equal(mapped.inventory[0].supplierPurchases[0].historyOnly, true);
  const result = recoverUnlinkedHistoricalSupplierLines({ ...mapped, invoices });
  assert.equal(result.inventory[0].stock, 2);
  assert.equal(result.linkedSalesCount, 2);
  assert.equal(result.invoices[0].items[0].supplierBillId, 'B37');
});

test('historical mapping updates source links without changing stock, product prices, or bill amounts', () => {
  const inventory = [{
    id: 'P1', name: 'NAYRA N-CH 888 V8 CHARGER', stock: 4,
    buyPrice: 120, buyCostEntered: 120, sellPrice: 250, gstRate: 18, supplierId: 'S-OLD', supplierName: 'Old source',
    units: [{ unitId: 'U1', status: 'In Stock' }], supplierPurchases: []
  }];
  const suppliers = [{
    id: 'S1', name: 'PM Telecom', balancePayable: 24,
    purchaseBills: [{ id: 'B1', invoiceNumber: 'PM-1', date: '2026-10-09', quantity: 6, totalAmount: 720, paymentStatus: 'UNVERIFIED', lines: [
      { lineId: 'L1', productId: 'TEMP', productName: 'NAYRA N-CH 888 V8 CHARGER', quantity: 6, unitCost: 120, unitCostEntered: 120, totalAmount: 720, gstRate: 0 }
    ] }]
  }];
  const beforeInventory = structuredClone(inventory);
  const beforeBill = structuredClone(suppliers[0].purchaseBills[0]);
  const result = mapHistoricalSupplierBillLines({ inventory, suppliers, supplierId: 'S1', billId: 'B1', productByLineId: { L1: 'P1' } });

  assert.equal(result.mappedCount, 1);
  assert.equal(result.inventory[0].stock, 4);
  assert.equal(result.inventory[0].buyPrice, beforeInventory[0].buyPrice);
  assert.equal(result.inventory[0].buyCostEntered, beforeInventory[0].buyCostEntered);
  assert.equal(result.inventory[0].sellPrice, beforeInventory[0].sellPrice);
  assert.deepEqual(result.inventory[0].units, beforeInventory[0].units);
  assert.equal(result.inventory[0].supplierPurchases[0].quantity, 6);
  assert.equal(result.inventory[0].supplierPurchases[0].historyOnly, true);
  assert.equal(result.inventory[0].supplierId, 'S-OLD');
  assert.equal(result.inventory[0].supplierPurchases[0].supplierId, 'S1');
  assert.equal(result.suppliers[0].purchaseBills[0].lines[0].productId, 'P1');
  assert.equal(result.suppliers[0].purchaseBills[0].lines[0].productName, 'NAYRA N-CH 888 V8 CHARGER');
  assert.equal(result.suppliers[0].purchaseBills[0].lines[0].mappedProductName, 'NAYRA N-CH 888 V8 CHARGER');
  assert.equal(result.suppliers[0].purchaseBills[0].totalAmount, beforeBill.totalAmount);
  assert.equal(result.suppliers[0].purchaseBills[0].paymentStatus, beforeBill.paymentStatus);
  assert.equal(result.suppliers[0].balancePayable, 24);
  assert.equal(inventory[0].supplierPurchases.length, 0);
  assert.equal(suppliers[0].purchaseBills[0].lines[0].productId, 'TEMP');
});

test('historical mapping rejects invalid suppliers, bills, or inventory products', () => {
  assert.throws(() => mapHistoricalSupplierBillLines({ suppliers: [], supplierId: 'missing', billId: 'B1' }), /Supplier record/);
  const suppliers = [{ id: 'S1', purchaseBills: [{ id: 'B1', lines: [{ lineId: 'L1', productId: 'TEMP' }] }] }];
  assert.throws(() => mapHistoricalSupplierBillLines({ suppliers, supplierId: 'S1', billId: 'missing', productByLineId: { L1: 'P1' } }), /Supplier bill/);
  assert.throws(() => mapHistoricalSupplierBillLines({ suppliers, supplierId: 'S1', billId: 'B1', productByLineId: { L1: 'missing' } }), /no longer exists/);
});

test('recovery creates one unpublished product, restores its sold price, and keeps remaining stock accurate', () => {
  const suppliers = [{ id: 'S1', name: 'Vijay Enterprises', purchaseBills: [{
    id: 'B37', invoiceNumber: '37', date: '2026-12-10', lines: [{
      lineId: 'L1', productName: 'Btterfly Rhino 500W', quantity: 4,
      unitCost: 2150, unitCostEntered: 2150, gstRate: 0
    }]
  }] }];
  const invoices = [
    { invoiceNo: 'ALZ-1', date: '2026-12-13', grandTotal: 2400, items: [{ id: 'ORPHAN-1', name: 'Btterfly Rhino 500W', qty: 1, rate: 2400 }] },
    { invoiceNo: 'ALZ-2', date: '2026-12-13', grandTotal: 2400, items: [{ id: 'ORPHAN-2', name: 'Btterfly Rhino 500W', qty: 1, rate: 2400 }] }
  ];
  const result = recoverUnlinkedHistoricalSupplierLines({ inventory: [], suppliers, invoices });
  assert.equal(result.createdCount, 1);
  assert.equal(result.linkedSalesCount, 2);
  assert.equal(result.inventory[0].stock, 2);
  assert.equal(result.inventory[0].sellPrice, 2400);
  assert.equal(result.inventory[0].sellingPriceRecoveredFromInvoice, 'ALZ-2');
  assert.equal(result.inventory[0].isPublished, false);
  assert.equal(result.inventory[0].supplierPurchases[0].quantity, 4);
  assert.deepEqual(result.inventory[0].units.map(unit => unit.status), ['Sold', 'Sold', 'In Stock', 'In Stock']);
  assert.equal(result.suppliers[0].purchaseBills[0].lines[0].productId, result.inventory[0].id);
  assert.equal(result.invoices[0].items[0].supplierAllocations[0].quantity, 1);
  assert.equal(result.invoices[1].items[0].supplierAllocations[0].quantity, 1);
  assert.equal(result.invoices[0].grandTotal, invoices[0].grandTotal);
  assert.equal(result.invoices[0].items[0].rate, invoices[0].items[0].rate);
  assert.equal(invoices[0].items[0].id, 'ORPHAN-1');

  const repeated = recoverUnlinkedHistoricalSupplierLines(result);
  assert.equal(repeated.createdCount, 0);
  assert.equal(repeated.inventory.length, 1);
  assert.equal(repeated.inventory[0].stock, 2);
  assert.equal(repeated.invoices[0].items[0].supplierAllocations.length, 1);
});

test('recovery reconciles already-created recovered items with a clear one-character sales typo', () => {
  const productId = 'REC-B37-L1';
  const suppliers = [{ id: 'S1', name: 'Vijay Enterprises', purchaseBills: [{
    id: 'B37', date: '2026-12-10', lines: [{ lineId: 'L1', productId, productName: 'Butterfly Rhino 500W', quantity: 4, unitCost: 2150 }]
  }] }];
  const inventory = [{
    id: productId, name: 'Butterfly Rhino 500W', stock: 4,
    supplierPurchases: [{ supplierId: 'S1', billId: 'B37', quantity: 4, source: 'automatic-historical-bill-recovery' }],
    units: Array.from({ length: 4 }, (_, index) => ({ unitId: `U${index + 1}`, supplierBillId: 'B37', status: 'In Stock' }))
  }];
  const invoices = [1, 2].map((number) => ({
    invoiceNo: `ALZ-${number}`, date: '2026-12-13', grandTotal: 2400,
    items: [{ id: `OLD-${number}`, name: 'Btterfly Rhino 500W', qty: 1, rate: 2400 }]
  }));
  const result = recoverUnlinkedHistoricalSupplierLines({ inventory, suppliers, invoices });
  assert.equal(result.inventory[0].stock, 2);
  assert.deepEqual(result.inventory[0].units.map(unit => unit.status), ['Sold', 'Sold', 'In Stock', 'In Stock']);
  assert.equal(result.linkedSalesCount, 2);
  assert.equal(result.invoices[0].items[0].productId, productId);
  assert.equal(result.invoices[1].items[0].supplierAllocations[0].quantity, 1);
  assert.equal(result.invoices[0].grandTotal, 2400);

  const repeated = recoverUnlinkedHistoricalSupplierLines(result);
  assert.equal(repeated.inventory[0].stock, 2);
  assert.equal(repeated.linkedSalesCount, 0);
  assert.equal(repeated.invoices[0].items[0].supplierAllocations.length, 1);
});

test('recovery restores a missing price on an existing stock item from a unique priced match', () => {
  const suppliers = [{ id: 'S1', name: 'Vijay Enterprises', purchaseBills: [{
    id: 'B37', date: '2026-12-10', lines: [{ lineId: 'L1', productId: 'CURRENT', productName: 'Butterfly Rhino 500W', quantity: 4, unitCostEntered: 2150 }]
  }] }];
  const inventory = [
    { id: 'CURRENT', name: 'Butterfly Rhino 500W', stock: 2, buyCostEntered: 2150, sellPrice: 0, supplierPurchases: [] },
    { id: 'SAVED', name: 'Butterfly Rhino 500W', stock: 0, buyCostEntered: 2100, sellPrice: 7490, supplierPurchases: [] }
  ];

  const result = recoverUnlinkedHistoricalSupplierLines({ inventory, suppliers, invoices: [] });
  assert.equal(result.inventory[0].sellPrice, 7490);
  assert.equal(result.inventory[0].stock, 2);
  assert.equal(result.inventory[0].buyCostEntered, 2150);
  assert.equal(result.restoredSellingPriceCount, 1);
});

test('recovery restores a missing selling price from the latest recorded sale for the same product', () => {
  const suppliers = [{ id: 'S1', name: 'Vijay Enterprises', purchaseBills: [{
    id: 'B37', date: '2026-12-10', lines: [{ lineId: 'L1', productId: 'CURRENT', productName: 'Butterfly Rhino 500W', quantity: 4, unitCostEntered: 2150 }]
  }] }];
  const inventory = [{ id: 'CURRENT', name: 'Butterfly Rhino 500W', stock: 2, sellPrice: 0 }];
  const invoices = [
    { invoiceNo: 'ALZ-1', date: '2026-12-12', priceIncludesGst: true, items: [{ id: 'CURRENT', name: 'Butterfly Rhino 500W', qty: 1, rate: 7400 }] },
    { invoiceNo: 'ALZ-2', date: '2026-12-13', priceIncludesGst: true, items: [{ id: 'CURRENT', name: 'Butterfly Rhino 500W', qty: 1, rate: 7490 }] }
  ];

  const result = recoverUnlinkedHistoricalSupplierLines({ inventory, suppliers, invoices });
  assert.equal(result.inventory[0].sellPrice, 7490);
  assert.equal(result.inventory[0].sellPriceIncludesGst, true);
  assert.equal(result.inventory[0].sellingPriceRecoveredFromInvoice, 'ALZ-2');
  assert.equal(result.restoredSellingPriceCount, 1);
  assert.equal(result.inventory[0].stock, 2);
});

test('recovery reconciles sales against an existing manually added inventory product', () => {
  const suppliers = [{ id: 'S1', name: 'Vijay Enterprises', purchaseBills: [{
    id: 'B37', date: '2026-12-10', lines: [{ lineId: 'L1', productId: 'MANUAL-1', productName: 'Butterfly Rhino 500W', quantity: 4, unitCost: 2150 }]
  }] }];
  const inventory = [{
    id: 'MANUAL-1', name: 'Butterfly Rhino 500W', stock: 4,
    supplierPurchases: [{ supplierId: 'S1', billId: 'B37', quantity: 4, source: 'historical-bill-mapping', historyOnly: true }],
    units: []
  }];
  const invoices = [1, 2].map(number => ({ date: '2026-12-13', grandTotal: 2400, items: [{
    id: 'MANUAL-1', productId: 'MANUAL-1', name: 'Btterfly Rhino 500W', qty: 1
  }] }));
  const result = recoverUnlinkedHistoricalSupplierLines({ inventory, suppliers, invoices });
  assert.equal(result.inventory[0].stock, 2);
  assert.equal(result.inventory[0].supplierPurchases[0].reconciledSoldQuantity, 2);
  assert.equal(result.linkedSalesCount, 2);
  assert.equal(result.invoices[0].items[0].supplierAllocations[0].quantity, 1);

  const repeated = recoverUnlinkedHistoricalSupplierLines(result);
  assert.equal(repeated.inventory[0].stock, 2);
  assert.equal(repeated.inventory[0].supplierPurchases[0].reconciledSoldQuantity, 2);
  assert.equal(repeated.linkedSalesCount, 0);
});

test('recovery repairs stock even when sales were linked before the sold units were marked', () => {
  const productId = 'REC-B37-L1';
  const suppliers = [{ id: 'S1', name: 'Vijay Enterprises', purchaseBills: [{
    id: 'B37', date: '2026-12-10', lines: [{ lineId: 'L1', productId, productName: 'Butterfly Rhino 500W', quantity: 4 }]
  }] }];
  const inventory = [{
    id: productId, name: 'Butterfly Rhino 500W', stock: 4,
    supplierPurchases: [{ supplierId: 'S1', billId: 'B37', quantity: 4, source: 'automatic-historical-bill-recovery' }],
    units: Array.from({ length: 4 }, (_, index) => ({ unitId: `U${index + 1}`, supplierBillId: 'B37', status: 'In Stock' }))
  }];
  const invoices = [1, 2].map(number => ({ date: '2026-12-13', grandTotal: 2400, items: [{
    id: productId, productId, supplierBillId: 'B37', name: 'Butterfly Rhino 500W', qty: 1,
    supplierAllocations: [{ supplierId: 'S1', supplierBillId: 'B37', quantity: 1 }]
  }] }));
  const result = recoverUnlinkedHistoricalSupplierLines({ inventory, suppliers, invoices });
  assert.equal(result.inventory[0].stock, 2);
  assert.deepEqual(result.inventory[0].units.map(unit => unit.status), ['Sold', 'Sold', 'In Stock', 'In Stock']);
  assert.equal(result.linkedSalesCount, 0);
  assert.equal(result.stockAdjustedCount, 1);
});

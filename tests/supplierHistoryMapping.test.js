import test from 'node:test';
import assert from 'node:assert/strict';
import { mapHistoricalSupplierBillLines, suggestHistoricalBillProductMappings } from '../src/utils/supplierHistoryMapping.js';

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

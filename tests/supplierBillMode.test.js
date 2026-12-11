import test from 'node:test';
import assert from 'node:assert/strict';
import { applySupplierBillInventoryUpdate, getSupplierBillBalancePayable, getSupplierBillFinancialFields } from '../src/utils/supplierBillMode.js';

test('history-only supplier bills preserve inventory without running the stock updater', () => {
  const inventory = [{ id: 'P1', stock: 3, buyPrice: 200, sellPrice: 300 }];
  let updaterCalled = false;
  const result = applySupplierBillInventoryUpdate(inventory, true, current => {
    updaterCalled = true;
    return current.map(product => ({ ...product, stock: product.stock + 2 }));
  });
  assert.equal(result, inventory);
  assert.equal(updaterCalled, false);
  assert.deepEqual(inventory, [{ id: 'P1', stock: 3, buyPrice: 200, sellPrice: 300 }]);
});

test('history-only supplier bills do not infer paid amounts or payable balances', () => {
  assert.deepEqual(getSupplierBillFinancialFields({ historyOnly: true, totalAmount: 165810 }), {
    paidAmount: 0,
    balanceDue: 0,
    paymentStatus: 'UNVERIFIED',
    recordedAsHistoryOnly: true
  });
  assert.equal(getSupplierBillBalancePayable({ historyOnly: true, currentBalance: 43099.96, totalAmount: 165810 }), 43099.96);
});

test('ordinary supplier receipts still update stock and the supplier payable', () => {
  const inventory = [{ id: 'P1', stock: 3 }];
  const result = applySupplierBillInventoryUpdate(inventory, false, current => current.map(product => ({ ...product, stock: 5 })));
  assert.deepEqual(result, [{ id: 'P1', stock: 5 }]);
  assert.deepEqual(getSupplierBillFinancialFields({ historyOnly: false, totalAmount: 500, existingBill: null }), { paidAmount: 0, balanceDue: 500 });
  assert.equal(getSupplierBillBalancePayable({ historyOnly: false, currentBalance: 100, totalAmount: 500 }), 600);
});

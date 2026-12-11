export const getSupplierBillFinancialFields = ({ historyOnly, totalAmount, existingBill } = {}) => {
  if (historyOnly) {
    return { paidAmount: 0, balanceDue: 0, paymentStatus: 'UNVERIFIED', recordedAsHistoryOnly: true };
  }
  const paidAmount = Number(existingBill?.paidAmount || 0);
  return { paidAmount, balanceDue: Math.max(0, Number(totalAmount || 0) - paidAmount) };
};

export const applySupplierBillInventoryUpdate = (inventory, historyOnly, updateInventory) => (
  historyOnly ? inventory : updateInventory(inventory)
);

export const getSupplierBillBalancePayable = ({ historyOnly, currentBalance, totalAmount, existingBill } = {}) => {
  const balance = Number(currentBalance) || 0;
  if (historyOnly) return balance;
  return Math.max(0, balance
    + (Number(totalAmount || 0) - Number(existingBill?.paidAmount || 0))
    - Number(existingBill?.balanceDue ?? Math.max(0, Number(existingBill?.totalAmount || 0) - Number(existingBill?.paidAmount || 0))));
};

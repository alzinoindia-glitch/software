export const formatSignedRupees = (value, { locale = 'en-IN', maximumFractionDigits = 2 } = {}) => {
  const amount = Number(value);
  const safeAmount = Number.isFinite(amount) ? amount : 0;
  const sign = safeAmount < 0 ? '-' : '+';
  return `${sign}₹${Math.abs(safeAmount).toLocaleString(locale, { maximumFractionDigits })}`;
};

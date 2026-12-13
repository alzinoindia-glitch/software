// Date-only business records must use the store's local calendar date, not UTC.
export const getLocalDateString = (date = new Date()) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

/** Normalize stored dates and timestamps to the browser's local business date. */
export const normalizeBusinessDate = value => {
  if (value instanceof Date && Number.isFinite(value.getTime())) return getLocalDateString(value);
  const text = String(value || '').trim();
  if (!text) return '';
  const dateMatch = text.match(/^(\d{4}-\d{2}-\d{2})(?:$|T)/);
  if (!dateMatch) return text.slice(0, 10);
  if (!text.includes('T')) return dateMatch[1];
  const hasTimezone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(text);
  if (!hasTimezone) return dateMatch[1];
  const parsed = new Date(text);
  return Number.isFinite(parsed.getTime()) ? getLocalDateString(parsed) : dateMatch[1];
};

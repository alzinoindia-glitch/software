export const getInvoicePrintZoom = (contentHeightPx, printableHeightPx) => {
  const contentHeight = Number(contentHeightPx);
  const printableHeight = Number(printableHeightPx);
  if (!Number.isFinite(contentHeight) || contentHeight <= 0 || !Number.isFinite(printableHeight) || printableHeight <= 0) {
    return 1;
  }
  return Math.min(1, printableHeight / contentHeight);
};

export const getInvoicePrintLayout = (contentHeightPx, printableHeightPx, minimumReadableZoom = 0.72) => {
  const zoom = getInvoicePrintZoom(contentHeightPx, printableHeightPx);
  const minimumZoom = Number.isFinite(Number(minimumReadableZoom))
    ? Math.min(1, Math.max(0.1, Number(minimumReadableZoom)))
    : 0.72;
  const multipage = zoom < minimumZoom;
  return { multipage, zoom: multipage ? 1 : zoom };
};

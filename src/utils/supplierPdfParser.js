const numeric = value => {
  const parsed = Number(String(value || '').replace(/[,₹\s]/g, '').replace(/[^\d.-]/g, ''));
  return Number.isFinite(parsed) ? parsed : 0;
};

const textOf = item => String(item?.str || '').trim();
const xOf = item => Number(item?.transform?.[4] || 0);
const yOf = item => Number(item?.transform?.[5] || 0);
const isNumberCell = value => /^\s*(?:₹\s*)?[\d,]+(?:\.\d+)?\s*(?:(?:pcs?|units?|nos?)(?:['’]s)?\.?)?\s*$/i.test(String(value || ''));

const groupByBaseline = items => {
  const groups = [];
  [...items].filter(item => textOf(item)).sort((a, b) => yOf(b) - yOf(a)).forEach(item => {
    const tolerance = item.isOcrWord ? 9.5 : 2.5;
    let group = groups.find(row => Math.abs(row.y - yOf(item)) <= (row.isOcrWord || item.isOcrWord ? 9.5 : tolerance));
    if (!group) {
      group = { y: yOf(item), items: [], isOcrWord: Boolean(item.isOcrWord) };
      groups.push(group);
    }
    group.items.push(item);
    group.isOcrWord ||= Boolean(item.isOcrWord);
  });
  return groups.map(group => ({ ...group, items: group.items.sort((a, b) => xOf(a) - xOf(b)) }))
    .sort((a, b) => b.y - a.y);
};

const headerKind = value => {
  const text = String(value || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  if (/\b(qty|quantity|units)\b/.test(text)) return 'quantity';
  if (/\bimei\s*2\b/.test(text)) return 'imei2';
  if (/\bimei\s*1\b|\bimeis?\b/.test(text)) return 'imei1';
  if (/\b(serial|sno|serial no)\b/.test(text)) return 'serial';
  if (/\b(hsn|sac)\b/.test(text)) return 'hsn';
  if (/^(?:gst|tax)(?: rate)?$/.test(text)) return 'gst';
  // A tax component column must never be mistaken for the product line amount.
  // Prefer the invoice's final amount column for stock cost extraction.
  if (/\b(cgst|sgst|igst|gst|tax)\b/.test(text) && /\b(amount|amt)\b/.test(text) && !/\b(taxable|net|base)\b/.test(text)) return 'taxAmount';
  if (/\b(rate|unit price|price|unit cost|cost)\b/.test(text)) return 'rate';
  if (/\b(amount|line total|total|taxable value|net amount)\b/.test(text)) return 'amount';
  if (/\b(description|particulars|product|item|goods)\b/.test(text)) return 'description';
  return '';
};

const columnRange = (columns, kind, preferredX = null) => {
  const matches = columns.filter(item => item.kind === kind).sort((a, b) => a.x - b.x);
  const column = preferredX == null
    ? (kind === 'amount' ? matches[matches.length - 1] : matches[0])
    : matches.find(item => item.x === preferredX);
  if (!column) return null;
  const positions = [...new Set(columns.map(item => item.x))].sort((a, b) => a - b);
  const index = positions.indexOf(column.x);
  return {
    min: index === 0 ? -Infinity : (positions[index - 1] + column.x) / 2,
    max: index === positions.length - 1 ? Infinity : (column.x + positions[index + 1]) / 2,
    x: column.x
  };
};

const inColumn = (item, range) => Boolean(range && xOf(item) >= range.min && xOf(item) < range.max);
const findNumeric = (items, range) => items.filter(item => inColumn(item, range) && isNumberCell(textOf(item)))
  .map(item => numeric(textOf(item))).find(value => value > 0) || 0;

export function parseSupplierPdfItems(items, inheritedColumns = null) {
  const safeItems = (items || []).filter(item => textOf(item));
  const hasSelectableText = safeItems.length > 0;
  const text = safeItems.map(textOf).join(' ');
  const labeledInvoiceNumber = text.match(/\b(?:tax\s+invoice|invoice|bill)\s*(?:no\.?|number|#)\s*[:#-]?\s*([A-Z0-9][A-Z0-9/-]{1,})/i)?.[1] || '';
  const invoiceNumber = labeledInvoiceNumber || text.match(/\bINV[-/][A-Z0-9-]+\b/i)?.[0] || '';
  const dateMatch = text.match(/\b(?:invoice\s+date|dated?|date)\s*:?\s*(?:(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})|(\d{4})[-/](\d{1,2})[-/](\d{1,2})|(\d{1,2})[-\s]([a-z]{3,9})[-\s](\d{2,4}))/i);
  const monthNumbers = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  const normalizedYear = year => Number(year) < 100 ? `20${String(year).padStart(2, '0')}` : String(year);
  const invoiceDate = dateMatch
    ? (dateMatch[4]
      ? `${dateMatch[4]}-${dateMatch[5].padStart(2, '0')}-${dateMatch[6].padStart(2, '0')}`
      : dateMatch[7]
        ? `${normalizedYear(dateMatch[9])}-${String(monthNumbers[dateMatch[8].slice(0, 3).toLowerCase()] || 0).padStart(2, '0')}-${dateMatch[7].padStart(2, '0')}`
        : `${normalizedYear(dateMatch[3])}-${dateMatch[2].padStart(2, '0')}-${dateMatch[1].padStart(2, '0')}`)
    : '';
  const gstText = text.toLowerCase().replace(/[()]/g, ' ');
  const includesGst = /\b(?:tax|gst)\s+inclusive\b|\binclusive\s+(?:of\s+)?(?:all\s+)?(?:tax|gst)\b|\b(?:tax|gst)\s+included\b/.test(gstText)
    ? true
    : /\b(?:tax|gst)\s+exclusive\b|\bexclusive\s+(?:of\s+)?(?:all\s+)?(?:tax|gst)\b|\b(?:tax|gst)\s+(?:extra|additional)\b/.test(gstText)
      ? false
      : null;

  const baselines = groupByBaseline(safeItems);
  const detectedHeader = baselines.map(row => {
    const columns = row.items.map(item => ({ kind: headerKind(textOf(item)), x: xOf(item) })).filter(item => item.kind);
    const kinds = new Set(columns.map(item => item.kind));
    return { y: row.y, columns, score: Number(kinds.has('description')) + Number(kinds.has('quantity')) + Number(kinds.has('rate') || kinds.has('amount')) };
  }).filter(row => row.score >= 3).sort((a, b) => b.score - a.score || b.y - a.y)[0];
  const header = detectedHeader || (inheritedColumns?.length && baselines.length
    ? { y: Math.max(...baselines.map(row => row.y)) + 3, columns: inheritedColumns }
    : null);

  if (!header) return { hasSelectableText, invoiceNumber, invoiceDate, includesGst, columns: null, lines: [] };
  const descriptionColumn = columnRange(header.columns, 'description');
  const quantityColumn = columnRange(header.columns, 'quantity');
  const hsnColumn = columnRange(header.columns, 'hsn');
  const serialColumn = columnRange(header.columns, 'serial');
  const imei1Column = columnRange(header.columns, 'imei1');
  const imei2Column = columnRange(header.columns, 'imei2');
  const rateColumns = header.columns.filter(item => item.kind === 'rate');
  const inclusiveRateLabel = baselines.flatMap(row => row.items
    .filter(item => yOf(item) < header.y && yOf(item) >= header.y - 15 && /incl(?:usive)?\.?\s*(?:of\s*)?tax/i.test(textOf(item)))
    .map(item => ({ x: xOf(item), y: yOf(item) })))[0];
  const inclusiveRateHeader = inclusiveRateLabel && rateColumns
    .map(column => ({ ...column, distance: Math.abs(column.x - inclusiveRateLabel.x) }))
    .filter(column => column.distance <= 30)
    .sort((a, b) => a.distance - b.distance)[0];
  const rateColumn = columnRange(header.columns, 'rate', inclusiveRateHeader?.x ?? null);
  const gstColumn = columnRange(header.columns, 'gst');
  const amountColumn = columnRange(header.columns, 'amount');
  const subtotalY = safeItems.filter(item => /sub\s*total|grand\s*total|amount\s*due|round\s*off|^\s*total\s*:?\s*$/i.test(textOf(item)))
    .map(yOf).filter(y => y < header.y).sort((a, b) => b - a)[0];
  const dataBottom = subtotalY ?? Math.min(...safeItems.filter(item => yOf(item) < header.y).map(yOf), 0);
  const anchors = baselines.filter(row => row.y < header.y - 2 && row.y > dataBottom - 2)
    .map(row => {
      const quantity = findNumeric(row.items, quantityColumn);
      const description = row.items.some(item => inColumn(item, descriptionColumn) && headerKind(textOf(item)) !== 'description' && /[a-zA-Z]{2,}/.test(textOf(item)));
      const hasPrice = findNumeric(row.items, rateColumn) > 0 || findNumeric(row.items, amountColumn) > 0;
      // OCR may put wrapped description words on lines above/below the row's
      // centered quantity and price. The full description is recovered from
      // the vertical row band below, so don't require it on the anchor line.
      return { ...row, quantity, valid: quantity > 0 && (description || row.isOcrWord) && hasPrice };
    }).filter(row => row.valid).sort((a, b) => b.y - a.y);

  const rows = anchors.map((anchor, index) => {
    const previousAnchor = anchors[index - 1];
    const nextAnchor = anchors[index + 1];
    // Treat each quantity/price baseline as the center of a table row. This
    // keeps all wrapped description lines with their row even when they don't
    // share the same OCR baseline as the numeric columns.
    const top = anchor.isOcrWord
      ? (previousAnchor ? (previousAnchor.y + anchor.y) / 2 : header.y - 2)
      : anchor.y + 2.1;
    const bottom = anchor.isOcrWord
      ? (nextAnchor ? (anchor.y + nextAnchor.y) / 2 : dataBottom - 1)
      : (nextAnchor ? nextAnchor.y + 2 : dataBottom - 1);
    const labelBoundary = baselines.filter(row => row.y < top && row.y > bottom
      && row.items.some(item => /\b(cgst|sgst|igst|cess)\s*(?:output|input)?\b|sub\s*total|grand\s*total|amount\s*due|round\s*off|^total$/i.test(textOf(item))))
      .map(row => row.y).sort((a, b) => b - a)[0];
    const cellBottom = labelBoundary == null ? bottom : Math.max(bottom, labelBoundary + 2);
    const cell = safeItems.filter(item => yOf(item) < top && yOf(item) > cellBottom);
    const descriptionMax = hsnColumn ? hsnColumn.min : quantityColumn?.min;
    const name = cell.filter(item => descriptionColumn && xOf(item) >= descriptionColumn.min && xOf(item) < descriptionMax
      && !inColumn(item, gstColumn)
      && !(xOf(item) < descriptionColumn.x - 10 && /^\d{1,3}$/.test(textOf(item))))
      .sort((a, b) => yOf(b) - yOf(a)).map(textOf).join(' ').replace(/\s*\/\s*/g, '/').replace(/\s+/g, ' ').trim();
    const hsn = cell.filter(item => inColumn(item, hsnColumn)).map(textOf).join('').replace(/\D/g, '');
    const readIdentifiers = range => cell.filter(item => inColumn(item, range)).map(textOf).join(' ').split(/[\s,;]+/).map(value => value.trim()).filter(value => value && /[a-z0-9]/i.test(value));
    const amount = findNumeric(cell, amountColumn);
    const rate = findNumeric(cell, rateColumn);
    const unitCost = inclusiveRateHeader && rate ? rate : amount && anchor.quantity ? amount / anchor.quantity : rate;
    const taxText = cell.filter(item => rateColumn && amountColumn && xOf(item) > rateColumn.x && xOf(item) < amountColumn.x).map(textOf).join(' ');
    const gstColumnText = cell.filter(item => inColumn(item, gstColumn)).map(textOf).join(' ');
    const gstSource = gstColumnText || taxText;
    const gstRates = [...gstSource.matchAll(/(\d+(?:\.\d+)?)\s*%/g)].map(match => Number(match[1]));
    const gstRate = gstRates.length ? gstRates.reduce((sum, value) => sum + value, 0) : null;
    const rateTimesQuantityMatchesAmount = rate > 0 && amount > 0 && anchor.quantity > 0
      && Math.abs(rate * anchor.quantity - amount) <= Math.max(2, amount * 0.005);
    const unitCostIncludesGst = inclusiveRateHeader
      ? true
      : includesGst ?? (gstRate && rateTimesQuantityMatchesAmount ? true : null);
    const gstAmountPerUnit = gstRate && unitCost > 0 && unitCostIncludesGst !== null
      ? Math.round((unitCostIncludesGst ? unitCost * gstRate / (100 + gstRate) : unitCost * gstRate / 100) * 100) / 100
      : null;
    return {
      name, hsn, quantity: anchor.quantity, unitCost, gstRate, unitCostIncludesGst, gstAmountPerUnit,
      identifiers: readIdentifiers(serialColumn), imei1Values: readIdentifiers(imei1Column), imei2Values: readIdentifiers(imei2Column)
    };
  }).filter(line => line.name.length >= 2 && line.quantity > 0 && line.unitCost > 0);

  return { hasSelectableText, invoiceNumber, invoiceDate, includesGst, columns: header.columns, lines: rows };
}

const extractInvoiceSupplier = pages => {
  const firstPage = (pages || []).find(page => (page || []).some(item => textOf(item))) || [];
  const rows = groupByBaseline(firstPage).map(row => row.items.map(textOf).join(' ').replace(/\s+/g, ' ').trim()).filter(Boolean);
  if (!rows.length) return null;

  const buyerIndex = rows.findIndex(row => /\b(bill(?:ed)?\s+to|ship(?:ped)?\s+to|details\s+of\s+(?:receiver|buyer)|buyer\s+details|consignee)\b/i.test(row));
  const sellerRows = rows.slice(0, buyerIndex > 0 ? buyerIndex : Math.min(rows.length, 24));
  const gstinPattern = /\b\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]Z[A-Z0-9]\b/i;
  const gstinRowIndex = sellerRows.findIndex(row => /\b(gstin|gst\s*in|gst\s*no)\b/i.test(row) && gstinPattern.test(row));
  const gstin = gstinRowIndex >= 0 ? sellerRows[gstinRowIndex].match(gstinPattern)?.[0]?.toUpperCase() || '' : '';
  const explicitSeller = sellerRows.map(row => row.match(/\b(?:seller|supplier|vendor|sold\s+by|bill\s+from)\s*[:-]\s*(.{3,})/i)?.[1]?.trim()).find(Boolean) || '';
  const ignoredName = /\b(tax\s+invoice|invoice\s+(?:no|number|date)|original\s+for|duplicate\s+for|gstin|gst\s*in|phone|mobile|email|address|state\s+code|place\s+of\s+supply|bill(?:ed)?\s+to|ship(?:ped)?\s+to|buyer|receiver|consignee|customer|total|page\s+\d+)\b/i;
  const gstContext = gstinRowIndex >= 0 ? sellerRows.slice(Math.max(0, gstinRowIndex - 5), gstinRowIndex + 1).reverse() : [];
  const namedRows = sellerRows.filter(row => /[a-z]{3}/i.test(row) && !ignoredName.test(row) && !/\b\d{6,}\b/.test(row) && row.length <= 90);
  const validName = row => /[a-z]{3}/i.test(row)
    && !ignoredName.test(row)
    && !/^alzino\b/i.test(row)
    && !/[#,/:]/.test(row)
    && !/\d/.test(row)
    && !/\b(market|lane|street|road|nagar|district|dist|state|telangana|andhra|pin|postal|school|complex|floor|shop|building)\b/i.test(row)
    && !/\b\d{1,2}[-/][a-z]{3,9}[-/]?\d{2,4}\b/i.test(row)
    && row.length <= 90;
  const name = explicitSeller || gstContext.find(validName) || namedRows.find(row => validName(row) && row.split(/\s+/).length >= 2) || '';
  const sellerText = sellerRows.join(' ');
  const phoneMatch = sellerText.match(/(?<!\d)(?:\+?91[\s-]?)?([6-9]\d{9})(?!\d)/);
  const phone = phoneMatch?.[1] || '';
  const knownCities = ['Hyderabad', 'Bodhan', 'Nizamabad', 'Secunderabad', 'Warangal', 'Karimnagar', 'Mumbai', 'Pune', 'Bengaluru', 'Chennai', 'Delhi', 'Vijayawada', 'Guntur', 'Visakhapatnam', 'Kolkata', 'Ahmedabad', 'Jaipur', 'Koti'];
  const city = knownCities.find(candidate => new RegExp(`\\b${candidate}\\b`, 'i').test(sellerText)) || '';
  const hasSupplierIdentity = Boolean(gstin || (name && !/^alzino\b/i.test(name)));
  if (!hasSupplierIdentity) return null;
  return { name: name.replace(/\s+/g, ' ').trim(), gstin, phone, city };
};

export function parseSupplierPdfPages(pages) {
  let columns = null;
  const results = (pages || []).map(items => {
    const result = parseSupplierPdfItems(items, columns);
    if (result.columns?.length) columns = result.columns;
    return result;
  });
  return {
    hasSelectableText: results.some(result => result.hasSelectableText),
    invoiceNumber: results.find(result => result.invoiceNumber)?.invoiceNumber || '',
    invoiceDate: results.find(result => result.invoiceDate)?.invoiceDate || '',
    includesGst: results.find(result => result.includesGst != null)?.includesGst ?? null,
    supplier: extractInvoiceSupplier(pages),
    lines: results.flatMap(result => result.lines)
  };
}

const nonProductRow = /\b(sub\s*total|grand\s*total|total\s*(?:amount|tax|qty|quantity)|amount\s*due|balance\s*due|round\s*off|taxable|cgst|sgst|igst|cess|discount|invoice|bill\s*no|hsn|description|particulars|quantity|qty|rate|price|amount|page\s*\d+)\b/i;
const numberTokens = value => [...String(value || '').matchAll(/(?:₹\s*)?\(?-?\d[\d,]*(?:\.\d{1,2})?\)?/g)]
  .map(match => ({ text: match[0], value: numeric(match[0]), index: match.index }))
  .filter(token => token.value > 0);

/**
 * Best-effort OCR recovery for scanned supplier invoices whose table headers
 * were not recognized. This intentionally returns draft candidates only; the
 * caller must keep the normal admin review/submit flow in place.
 */
export function parseSupplierOcrRows(pages) {
  const results = [];
  for (const page of pages || []) {
    const rows = groupByBaseline(page || []);
    const candidates = [];
    for (const row of rows) {
      const rowText = row.items.map(textOf).join(' ').replace(/\s+/g, ' ').trim();
      if (!rowText || nonProductRow.test(rowText)) continue;
      const words = row.items.filter(item => (/[a-z]{2,}/i.test(textOf(item)) || /\d+[a-z]|[a-z]+\d/i.test(textOf(item))) && !/^nos?\.?$/i.test(textOf(item)));
      const numbers = row.items.flatMap(item => numberTokens(textOf(item)).map(token => ({ ...token, x: xOf(item) })));
      if (!words.length || numbers.length < 2) continue;

      // Invoice item rows usually contain a small integer quantity followed by
      // one or more monetary values. HSN-like 6–10 digit tokens are not qtys.
      // Quantity units commonly follow the number ("2 PCS", "1 NO'S").
      // They are text, but must not push the description boundary past Qty.
      const quantityUnitWord = /^(?:pc|pcs|piece|pieces|no|nos|unit|units|set|sets|pair|pairs|box|boxes|pkt|pack|packs|mtr|meter|meters|kg|gm|gms|ltr|litre|litres)$/i;
      const descriptionWords = words.filter(item => !quantityUnitWord.test(textOf(item).replace(/[.'’]/g, '')));
      const lastDescriptionX = Math.max(...descriptionWords.map(item => xOf(item)));
      const quantityToken = numbers.find(token => token.x > lastDescriptionX && Number.isInteger(token.value) && token.value >= 1 && token.value <= 999 && String(Math.trunc(token.value)).length <= 3);
      const moneyTokens = numbers.filter(token => token !== quantityToken && token.value >= 10 && token.value < 100000000 && (!Number.isInteger(token.value) || String(Math.trunc(token.value)).length < 6));
      if (!quantityToken || !moneyTokens.length) continue;

      const firstDescriptionX = Math.min(...descriptionWords.map(item => xOf(item)));
      const nameWords = row.items.filter(item => xOf(item) >= firstDescriptionX - 30 && xOf(item) < quantityToken.x
        && /[\p{L}\p{N}]{2}/u.test(textOf(item)) && !/^\d{6,}$/.test(textOf(item))).map(textOf);
      const name = nameWords.join(' ').replace(/[^\p{L}\p{N}&+./()' -]/gu, ' ').replace(/\s+/g, ' ').trim();
      if (name.length < 3 || !/[a-z]{2,}/i.test(name)) continue;
      const hsn = row.items.find(item => xOf(item) >= firstDescriptionX && xOf(item) < quantityToken.x && /^\d{6,10}$/.test(textOf(item)))?.str || '';
      const orderedMoney = [...moneyTokens].sort((a, b) => a.x - b.x || a.index - b.index);
      const lineTotal = orderedMoney.at(-1);
      const printedUnitPrice = orderedMoney.find(token => token.x > quantityToken.x && token !== lineTotal);
      const percentMatch = rowText.match(/\b(\d{1,2}(?:\.\d+)?)\s*%/);
      const gstRate = percentMatch ? Number(percentMatch[1]) : null;
      const priceMatchesLineTotal = Boolean(printedUnitPrice && lineTotal
        && Math.abs(printedUnitPrice.value * quantityToken.value - lineTotal.value) <= Math.max(2, lineTotal.value * 0.005));
      const unitCostIncludesGst = priceMatchesLineTotal && gstRate ? true : null;
      const unitCost = priceMatchesLineTotal
        ? printedUnitPrice.value
        : Math.round((lineTotal.value / quantityToken.value) * 100) / 100;
      candidates.push({
        name,
        ocrY: row.y,
        hsn,
        quantity: quantityToken.value,
        // When the printed unit rate times Qty equals the final line amount,
        // retain that rate. This handles bills that show included GST as a
        // separate breakdown column alongside the gross line amount.
        unitCost,
        gstRate,
        unitCostIncludesGst,
        gstAmountPerUnit: gstRate && unitCostIncludesGst
          ? Math.round((unitCost * gstRate / (100 + gstRate) + Number.EPSILON) * 100) / 100 : null,
        identifiers: [],
        imei1Values: [],
        imei2Values: [],
        extractionConfidence: 'review'
      });
    }
    // Scanned invoices often center the quantity and price vertically in a
    // tall table cell while the product name wraps across several OCR lines.
    // Recover these rows by finding numeric anchors first, then collecting the
    // description from the surrounding cell band.
    const numericAnchors = rows.map(row => {
      const numbers = row.items.flatMap(item => numberTokens(textOf(item)).map(token => ({ ...token, x: xOf(item) })));
      const isMoney = token => token.value >= 10
        && (!Number.isInteger(token.value) || String(Math.trunc(token.value)).length < 6);
      const qtyToken = numbers.filter(token => token.x > 25
          && Number.isInteger(token.value) && token.value >= 1 && token.value <= 999)
        .sort((a, b) => b.x - a.x)
        .find(token => numbers.filter(item => item.x > token.x && isMoney(item)).length >= 2);
      if (!qtyToken) return null;
      const money = numbers.filter(token => token.x > qtyToken.x && isMoney(token));
      const amount = [...money].sort((a, b) => b.x - a.x || b.index - a.index)[0];
      const unitPrice = money.filter(token => token.x > qtyToken.x && token !== amount)
        .sort((a, b) => a.x - b.x)[0];
      return { row, qtyToken, amount, unitPrice, money };
    }).filter(Boolean).sort((a, b) => b.row.y - a.row.y);
    for (let index = 0; index < numericAnchors.length; index += 1) {
      const anchor = numericAnchors[index];
      const previous = numericAnchors[index - 1];
      const next = numericAnchors[index + 1];
      const top = previous ? (previous.row.y + anchor.row.y) / 2
        : anchor.row.y + Math.max(28, next ? anchor.row.y - next.row.y : 28);
      const bottom = next ? (anchor.row.y + next.row.y) / 2
        : anchor.row.y - Math.max(28, previous ? previous.row.y - anchor.row.y : 28);
      const cell = (page || []).filter(item => yOf(item) <= top && yOf(item) >= bottom);
      const name = cell.filter(item => xOf(item) > 25 && xOf(item) < anchor.qtyToken.x
          && /[a-z]{2,}/i.test(textOf(item)) && !/^\d{6,10}$/.test(textOf(item)))
        .sort((a, b) => yOf(b) - yOf(a) || xOf(a) - xOf(b))
        .map(textOf).join(' ').replace(/[^\p{L}\p{N}&+./()' -]/gu, ' ').replace(/\s+/g, ' ').trim();
      if (name.length < 3) continue;
      const amount = anchor.amount.value;
      const rateMatchesTotal = Boolean(anchor.unitPrice
        && Math.abs(anchor.unitPrice.value * anchor.qtyToken.value - amount) <= Math.max(2, amount * 0.005));
      const unitCost = rateMatchesTotal ? anchor.unitPrice.value
        : Math.round((amount / anchor.qtyToken.value) * 100) / 100;
      const rowText = cell.map(textOf).join(' ');
      const percentMatch = rowText.match(/\b(\d{1,2}(?:\.\d+)?)\s*%/);
      const gstRate = percentMatch ? Number(percentMatch[1]) : null;
      const includesGst = Boolean(gstRate && rateMatchesTotal);
      if (candidates.some(candidate => candidate.quantity === anchor.qtyToken.value
        && Math.abs(candidate.unitCost - unitCost) < 0.02
        && (candidate.ocrY == null || Math.abs(candidate.ocrY - anchor.row.y) <= 12))) continue;
      candidates.push({
        name,
        ocrY: anchor.row.y,
        hsn: cell.find(item => /^\d{6,10}$/.test(textOf(item)) && xOf(item) < anchor.qtyToken.x)?.str || '',
        quantity: anchor.qtyToken.value,
        unitCost,
        gstRate,
        unitCostIncludesGst: gstRate ? includesGst : null,
        gstAmountPerUnit: gstRate && includesGst
          ? Math.round((unitCost * gstRate / (100 + gstRate) + Number.EPSILON) * 100) / 100 : null,
        identifiers: [], imei1Values: [], imei2Values: [], extractionConfidence: 'review'
      });
    }
    const unique = new Set();
    for (const candidate of [...candidates].sort((a, b) => (b.ocrY || 0) - (a.ocrY || 0))) {
      const key = `${candidate.name.toLowerCase()}|${candidate.quantity}|${candidate.unitCost}`;
      if (!unique.has(key)) { unique.add(key); const { ocrY: _ocrY, ...result } = candidate; results.push(result); }
    }
  }
  return results;
}

/**
 * Parse scanned invoices whose table uses aligned columns and numbered rows.
 * Whole-page OCR can merge descriptions from every row into one line; this
 * parser uses the printed row number + quantity/rate/amount column positions
 * as strong row anchors and joins wrapped description lines only within each
 * numbered row. It deliberately ignores rows without all three numeric cells.
 */
export function parseSupplierOcrInvoiceTable(pages) {
  const output = [];
  for (const page of pages || []) {
    const rows = groupByBaseline(page || []);
    const anchors = rows.map(row => {
      const cell = (min, max) => row.items.filter(item => xOf(item) >= min && xOf(item) < max);
      const serial = cell(6, 35).map(item => numeric(textOf(item))).find(value => Number.isInteger(value) && value > 0 && value <= 999);
      let quantity = cell(315, 370).map(item => numeric(textOf(item))).find(value => Number.isInteger(value) && value > 0 && value <= 999);
      const rateToken = cell(370, 428).find(item => numberTokens(textOf(item)).length);
      const amountToken = cell(520, 600).find(item => numberTokens(textOf(item)).length);
      if (!serial || !rateToken || !amountToken) return null;
      let unitCost = numeric(textOf(rateToken));
      // OCR occasionally drops the decimal mark in rates such as 1,930.00.
      if (unitCost >= 100000 && unitCost < 10000000) unitCost /= 100;
      if (unitCost < 1 || unitCost > 1000000) return null;
      if (!quantity) {
        const amount = numeric(textOf(amountToken));
        const ratio = amount / unitCost;
        // A few printed digits are misread as letters; infer Qty only when the
        // independently printed line amount is an exact rate multiple.
        if (Number.isInteger(ratio) && ratio >= 1 && ratio <= 999) quantity = ratio;
      }
      if (!quantity) return null;
      const gstText = cell(425, 515).map(textOf).join(' ');
      const gstRate = gstText.match(/\b(\d{1,2}(?:\.\d+)?)\s*%/);
      return { row, serial, quantity, unitCost, gstRate: gstRate ? Number(gstRate[1]) : null };
    }).filter(Boolean).sort((a, b) => b.row.y - a.row.y);

    const descriptionRows = rows.map(row => ({
      y: row.y,
      items: row.items.filter(item => xOf(item) >= 28 && xOf(item) < 200
        && /[\p{L}\p{N}]/u.test(textOf(item)))
    })).filter(row => row.items.length).sort((a, b) => b.y - a.y);
    const descriptionClusters = [];
    for (const row of descriptionRows) {
      const text = row.items.map(textOf).join(' ');
      if (/\b(item\s*name|description|particulars|total|taxable|cgst|sgst|invoice|bank details)\b/i.test(text)) continue;
      const cluster = descriptionClusters.at(-1);
      if (!cluster || cluster.lastY - row.y > 14) descriptionClusters.push({ y: row.y, lastY: row.y, rows: [row] });
      else {
        cluster.rows.push(row);
        cluster.lastY = row.y;
        cluster.y = cluster.rows.reduce((sum, part) => sum + part.y, 0) / cluster.rows.length;
      }
    }
    const firstAnchorY = anchors[0]?.row.y || 0;
    const lastAnchorY = anchors.at(-1)?.row.y || 0;
    const parsedLineValue = anchors.reduce((sum, anchor) => sum + anchor.quantity * anchor.unitCost, 0);
    const invoiceTotalMatches = anchors.some(anchor => anchor.gstRate != null)
      && rows.some(row => row.y < lastAnchorY - 8 && row.items.some(item => xOf(item) >= 520
        && numberTokens(textOf(item)).some(token => Math.abs(token.value - parsedLineValue) <= Math.max(1, parsedLineValue * 0.002))));
    for (const anchor of anchors) {
      const nameCluster = descriptionClusters
        .filter(cluster => cluster.y <= firstAnchorY + 2 && cluster.y >= lastAnchorY - 2)
        .sort((a, b) => Math.abs(a.y - anchor.row.y) - Math.abs(b.y - anchor.row.y))[0];
      if (!nameCluster) continue;
      const name = nameCluster.rows.flatMap(row => row.items.sort((a, b) => xOf(a) - xOf(b)))
        .map(textOf).join(' ')
        .replace(/[^\p{L}\p{N}&+./()' -]/gu, ' ')
        .replace(/\s+/g, ' ').trim()
        .replace(/^(?:\d{1,3}\s+)?\|\s*/, '')
        .replace(/\s+/g, ' ');
      if (name.length < 3 || !/[a-z]{2}/i.test(name)) continue;
      const hsn = anchor.row.items.find(item => xOf(item) >= 200 && xOf(item) < 315 && /^\d{6,10}$/.test(textOf(item)))?.str || '';
      output.push({
        name, hsn, quantity: anchor.quantity, unitCost: Math.round(anchor.unitCost * 100) / 100,
        gstRate: anchor.gstRate, unitCostIncludesGst: anchor.gstRate == null || !invoiceTotalMatches ? null : true,
        gstAmountPerUnit: null,
        identifiers: [], imei1Values: [], imei2Values: [], extractionConfidence: 'review'
      });
    }
  }
  return output;
}

export function supplierPdfOcrWordsToItems(words, viewport, scale = 1, lines = []) {
  const lineWords = (lines || []).flatMap(line => (line.words || []).map(word => ({ word, baseline: line.baseline?.y0 })));
  const sourceWords = lineWords.length ? lineWords : (words || []).map(word => ({ word, baseline: null }));
  return sourceWords.filter(({ word }) => String(word?.text || '').trim() && word?.bbox).map(({ word, baseline }) => {
    const x = Number(word.bbox.x0);
    const yTop = Number(word.bbox.y1);
    if (!Number.isFinite(x) || !Number.isFinite(yTop)) return null;
    const rowY = baseline !== null && baseline !== undefined && Number.isFinite(Number(baseline))
      ? Number(baseline) : (Number(word.bbox.y0) + yTop) / 2;
    return {
      str: String(word.text).trim(),
      // Tesseract line baselines align separate product, quantity and amount
      // columns. Word-box centers vary with ascenders and descenders, so use
      // the recognized row baseline whenever Tesseract provides one.
      transform: [0, 0, 0, 0, x / scale, (Number(viewport.height) - rowY) / scale],
      isOcrWord: true
    };
  }).filter(Boolean);
}

// Tesseract.js v7 returns recognized words under blocks/paragraphs/lines
// when block output is requested. Accept both that shape and the legacy
// top-level words/lines shape so OCR results are never silently discarded.
export function supplierPdfOcrResultToItems(data, viewport, scale = 1) {
  const nestedLines = (data?.blocks || []).flatMap(block => block.paragraphs || [])
    .flatMap(paragraph => paragraph.lines || []);
  const lines = Array.isArray(data?.lines) && data.lines.length ? data.lines : nestedLines;
  const nestedWords = lines.flatMap(line => line.words || []);
  const words = Array.isArray(data?.words) && data.words.length ? data.words : nestedWords;
  return supplierPdfOcrWordsToItems(words, viewport, scale, lines);
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSupplierOcrInvoiceTable, parseSupplierOcrRows, parseSupplierPdfItems, parseSupplierPdfPages, supplierPdfOcrResultToItems, supplierPdfOcrWordsToItems } from '../src/utils/supplierPdfParser.js';

const textItem = (str, x, y) => ({ str, transform: [1, 0, 0, 1, x, y] });

test('reads Tesseract.js v7 nested blocks when converting scanned PDF OCR output', () => {
  const y = 700;
  const line = (entries, baseline) => ({
    baseline: { y0: baseline },
    words: entries.map(([text, x]) => ({ text, bbox: { x0: x, y0: baseline - 8, x1: x + 45, y1: baseline + 8 } }))
  });
  const result = supplierPdfOcrResultToItems({ blocks: [{ paragraphs: [{ lines: [
    line([['Description', 100], ['Qty', 700], ['Rate', 800], ['Amount', 1050]], 900),
    line([['Butterfly', 100], ['Mixer', 200], ['2', 700], ['1,705.00', 800], ['3,410.00', 1050]], y)
  ] }] }] }, { height: 1000 }, 1);
  const parsed = parseSupplierOcrRows([result]);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].name, 'Butterfly Mixer');
  assert.equal(parsed[0].quantity, 2);
  assert.equal(parsed[0].unitCost, 1705);
});

test('parses numbered scanned invoice rows and keeps wrapped product descriptions together', () => {
  const row = (str, x, y) => ({ str, isOcrWord: true, transform: [1, 0, 0, 1, x, y] });
  const parsed = parseSupplierOcrInvoiceTable([[
    row('Item Name', 40, 820), row('Quantity', 330, 820), row('Price', 390, 820), row('Amount', 540, 820),
    row('1', 10, 800), row('Mixer', 40, 800), row('85094090', 210, 800), row('2', 337, 800), row('1,000.00', 382, 800), row('(18%)', 455, 800), row('2,000.00', 540, 800),
    row('2', 10, 760), row('Triply Kadai', 40, 785), row('with Steel Lid', 40, 773), row('26cm', 40, 760), row('732393', 210, 760), row('4', 337, 760), row('1,500.00', 382, 760), row('(5%)', 455, 760), row('6,000.00', 540, 760),
    row('Total', 40, 700), row('6', 337, 700), row('8,000.00', 540, 700)
  ]]);
  assert.equal(parsed.length, 2);
  assert.deepEqual(parsed.map(line => [line.name, line.quantity, line.unitCost, line.hsn]), [
    ['Mixer', 2, 1000, '85094090'],
    ['Triply Kadai with Steel Lid 26cm', 4, 1500, '732393']
  ]);
});

test('extracts product rows from a variable supplier table with wrapped descriptions', () => {
  const items = [
    textItem('Invoice No: INV-AM2627-2660', 40, 780),
    textItem('Invoice Date: 15/11/2026', 410, 780),
    textItem('Prices are GST inclusive', 40, 750),
    textItem('Description', 48, 710),
    textItem('HSN', 235, 710),
    textItem('Qty', 320, 710),
    textItem('Rate', 405, 710),
    textItem('Amount', 540, 710),
    textItem('Wireless Earbuds Model X', 48, 686),
    textItem('with charging case', 48, 676),
    textItem('85183000', 235, 686),
    textItem('2', 320, 686),
    textItem('100.00', 405, 686),
    textItem('18%', 500, 686),
    textItem('236.00', 540, 686),
    textItem('USB-C Cable 1m', 48, 650),
    textItem('85444200', 235, 650),
    textItem('1', 320, 650),
    textItem('50.00', 405, 650),
    textItem('59.00', 540, 650),
    textItem('Subtotal', 440, 625)
  ];

  const result = parseSupplierPdfItems(items);
  assert.equal(result.invoiceNumber, 'INV-AM2627-2660');
  assert.equal(result.invoiceDate, '2026-11-15');
  assert.equal(result.includesGst, true);
  assert.equal(result.lines.length, 2);
  assert.deepEqual(result.lines[0], {
    name: 'Wireless Earbuds Model X with charging case',
    hsn: '85183000',
    quantity: 2,
    unitCost: 118,
    gstRate: 18,
    unitCostIncludesGst: true,
    gstAmountPerUnit: 18,
    identifiers: [],
    imei1Values: [],
    imei2Values: []
  });
  assert.equal(result.lines[1].name, 'USB-C Cable 1m');
  assert.equal(result.lines[1].quantity, 1);
});

test('imports Uday Samrat style invoice rows with NO\'S quantities and inclusive-tax rates', () => {
  const result = parseSupplierPdfItems([
    textItem('Invoice No.', 490, 540), textItem('E-INV/1005/26-27', 490, 526),
    textItem('Dated', 625, 540), textItem('14-Nov-26', 625, 526),
    textItem('Sl', 61, 445), textItem('No.', 61, 435), textItem('Description of Goods', 95, 445),
    textItem('GST', 198, 445), textItem('Rate', 199, 436), textItem('Quantity', 227, 445),
    textItem('Rate', 278, 445), textItem('(Incl. of Tax)', 268, 436), textItem('Rate', 321, 445),
    textItem('per', 356, 445), textItem('Disc. %', 374, 445), textItem('Disc Amt', 403, 445), textItem('Amount', 451, 445),
    textItem('1', 63, 421), textItem('WPL 73641/42 REF 215', 73, 421), textItem('R 5S INV ENCHANT Y', 73, 411),
    textItem('18 %', 199, 421), textItem("2 NO'S", 231, 421), textItem('16,500.00', 268, 421),
    textItem('13,983.05', 312, 421), textItem("NO'S", 355, 421), textItem('27,966.10', 451, 421),
    textItem('CGST OUTPUT', 119, 383), textItem('2,516.95', 457, 383),
    textItem('SGST OUTPUT', 120, 374), textItem('2,516.95', 457, 374),
    textItem('Total', 170, 189), textItem('₹ 33,000.00', 438, 189)
  ]);
  assert.equal(result.invoiceNumber, 'E-INV/1005/26-27');
  assert.equal(result.invoiceDate, '2026-11-14');
  assert.equal(result.lines.length, 1);
  assert.equal(result.lines[0].name, 'WPL 73641/42 REF 215 R 5S INV ENCHANT Y');
  assert.equal(result.lines[0].quantity, 2);
  assert.equal(result.lines[0].unitCost, 16500);
  assert.equal(result.lines[0].gstRate, 18);
  assert.equal(result.lines[0].unitCostIncludesGst, true);
});

test('imports IMEI and serial columns when they are printed on a supplier PDF', () => {
  const result = parseSupplierPdfItems([
    textItem('Description', 40, 710), textItem('Serial Number', 250, 710), textItem('Qty', 400, 710), textItem('Rate', 500, 710), textItem('Amount', 600, 710),
    textItem('Sony TV Model X', 40, 680), textItem('SN-001', 250, 680), textItem('5', 400, 680), textItem('100', 500, 680), textItem('500', 600, 680),
    textItem('SN-002', 250, 670), textItem('SN-003', 250, 660), textItem('Subtotal', 500, 630)
  ]);
  assert.equal(result.lines.length, 1);
  assert.deepEqual(result.lines[0].identifiers, ['SN-001', 'SN-002', 'SN-003']);
  assert.equal(result.lines[0].quantity, 5);
});

test('recognizes alternate header wording and GST-exclusive invoices', () => {
  const result = parseSupplierPdfItems([
    textItem('Bill No: 981', 40, 800),
    textItem('Date: 2026-11-18', 410, 800),
    textItem('GST extra', 40, 760),
    textItem('Particulars', 80, 700),
    textItem('Quantity', 350, 700),
    textItem('Unit Price', 465, 700),
    textItem('Line Total', 585, 700),
    textItem('Screen protector', 80, 676),
    textItem('3', 350, 676),
    textItem('₹200.00', 465, 676),
    textItem('₹600.00', 585, 676),
    textItem('Grand Total', 480, 640)
  ]);
  assert.equal(result.invoiceNumber, '981');
  assert.equal(result.invoiceDate, '2026-11-18');
  assert.equal(result.includesGst, false);
  assert.equal(result.lines.length, 1);
  assert.equal(result.lines[0].name, 'Screen protector');
  assert.equal(result.lines[0].quantity, 3);
  assert.equal(result.lines[0].unitCost, 200);
});

test('does not guess product lines when a table header is absent', () => {
  const result = parseSupplierPdfItems([
    textItem('Invoice INV-ACME-43', 50, 800),
    textItem('Phone case', 50, 680),
    textItem('2', 400, 680),
    textItem('100', 550, 680)
  ]);
  assert.equal(result.lines.length, 0);
  assert.equal(result.hasSelectableText, true);
});

test('identifies scanned or image-only PDFs with no selectable text', () => {
  const result = parseSupplierPdfItems([]);
  assert.equal(result.hasSelectableText, false);
  assert.equal(result.lines.length, 0);
});

test('uses table columns from the first page when later invoice pages omit repeated headers', () => {
  const firstPage = [
    textItem('Description', 48, 710), textItem('HSN', 235, 710), textItem('Qty', 320, 710),
    textItem('Rate', 405, 710), textItem('Amount', 540, 710),
    textItem('Phone Case', 48, 680), textItem('392690', 235, 680), textItem('1', 320, 680),
    textItem('100', 405, 680), textItem('100', 540, 680)
  ];
  const secondPage = [
    textItem('Invoice No: PAGE-2', 40, 780), textItem('Charger 20W', 48, 700),
    textItem('850440', 235, 700), textItem('2', 320, 700), textItem('250', 405, 700),
    textItem('500', 540, 700), textItem('Grand Total', 440, 650)
  ];

  const result = parseSupplierPdfPages([firstPage, secondPage]);
  assert.equal(result.lines.length, 2);
  assert.deepEqual(result.lines.map(line => line.name), ['Phone Case', 'Charger 20W']);
  assert.equal(result.lines[1].quantity, 2);
  assert.equal(result.invoiceNumber, 'PAGE-2');
});

test('maps OCR canvas word bounds into PDF text-item coordinates', () => {
  const [item] = supplierPdfOcrWordsToItems([
    { text: 'Camera', bbox: { x0: 80, y0: 290, x1: 150, y1: 320 } },
    { text: '', bbox: { x0: 1, y0: 1, x1: 2, y1: 2 } }
  ], { height: 1000 }, 2);
  assert.equal(item.str, 'Camera');
  assert.equal(item.transform[4], 40);
  assert.equal(item.transform[5], 347.5);
  assert.equal(item.isOcrWord, true);
});

test('joins OCR words with uneven boxes and recognizes quantity before PCS unit text', () => {
  const words = [
    { text: 'Mixer', bbox: { x0: 40, y0: 275, x1: 90, y1: 320 } },
    { text: 'Grinder', bbox: { x0: 100, y0: 280, x1: 170, y1: 310 } },
    { text: '2', bbox: { x0: 300, y0: 285, x1: 310, y1: 315 } },
    { text: 'PCS', bbox: { x0: 320, y0: 280, x1: 350, y1: 310 } },
    { text: '100', bbox: { x0: 400, y0: 275, x1: 430, y1: 320 } },
    { text: '200', bbox: { x0: 500, y0: 280, x1: 530, y1: 310 } }
  ];
  const ocrPage = supplierPdfOcrWordsToItems(words, { height: 1000 }, 2);
  const lines = parseSupplierOcrRows([ocrPage]);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].name, 'Mixer Grinder');
  assert.equal(lines[0].quantity, 2);
  assert.equal(lines[0].unitCost, 100);
});

test('extracts supplier invoice items with serial numbers, HSN, GST columns and unit quantities', () => {
  const words = [
    { text: '1', bbox: { x0: 24, y0: 1260, x1: 34, y1: 1290 } },
    { text: 'PESTLE', bbox: { x0: 90, y0: 1250, x1: 155, y1: 1295 } },
    { text: '-4J', bbox: { x0: 162, y0: 1258, x1: 190, y1: 1288 } },
    { text: '750W', bbox: { x0: 198, y0: 1255, x1: 245, y1: 1290 } },
    { text: '85094090', bbox: { x0: 510, y0: 1255, x1: 590, y1: 1290 } },
    { text: '2', bbox: { x0: 820, y0: 1255, x1: 835, y1: 1290 } },
    { text: 'PCS', bbox: { x0: 840, y0: 1255, x1: 880, y1: 1290 } },
    { text: '3,667.00', bbox: { x0: 900, y0: 1255, x1: 980, y1: 1290 } },
    { text: '1,118.75', bbox: { x0: 1080, y0: 1255, x1: 1160, y1: 1290 } },
    { text: '(18%)', bbox: { x0: 1170, y0: 1255, x1: 1220, y1: 1290 } },
    { text: '7,334.00', bbox: { x0: 1300, y0: 1255, x1: 1380, y1: 1290 } }
  ];
  const items = supplierPdfOcrWordsToItems(words, { height: 1400 }, 3, [{ words, baseline: { y0: 1260 } }]);
  const lines = parseSupplierOcrRows([items]);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].name, 'PESTLE -4J 750W');
  assert.equal(lines[0].hsn, '85094090');
  assert.equal(lines[0].quantity, 2);
  assert.equal(lines[0].unitCost, 3667);
  assert.equal(lines[0].gstRate, 18);
  assert.equal(lines[0].unitCostIncludesGst, true);
  assert.equal(new Set(items.map(item => item.transform[5])).size, 1);
});

test('recovers all 19 rows and 45 units from the Vijay Enterprises invoice table layout', () => {
  const sourceRows = [
    ['PESTLE -4J 750W', '85094090', 2, 3667, '1,118.75 (18%)', 7334],
    ['Preethi Galaxy 750W 3 jar', '85094090', 2, 3428, '1,045.83 (18%)', 6856],
    ['Preethi Popular 750W 3 jar', '85094090', 2, 4042, '1,233.15 (18%)', 8084],
    ['Preeethi ECO Plus 750W 4 jar', '85094090', 2, 4902, '1,495.53 (18%)', 9804],
    ['Preethi TITAN', '85094090', 2, 4402, '1,342.98 (18%)', 8804],
    ['Preethi Crown', '85094090', 4, 2340, '1,427.80 (18%)', 9360],
    ['Butterfly DUO 2B GLASS TOP', '73211110', 4, 2720, '1,659.66 (18%)', 10880],
    ['Butterfly DUO PLUS 2B GLASS TOP STOVE', '73211110', 4, 2888, '1,762.17 (18%)', 11552],
    ['Preethi Majestic 1000W', '85094090', 2, 4450, '1,357.63 (18%)', 8900],
    ['Triply Kadai Stainless steel lid 24cm', '732393', 2, 1705, '162.38 (5%)', 3410],
    ['Triply Kadai Stainless steel lid 26cm', '732393', 2, 1930, '183.81 (5%)', 3860],
    ['Triply Stainless Steel Kadai with lid 28cm', '732393', 2, 2151, '204.86 (5%)', 4302],
    ['Super smooth Cast iron Double handle tawa 12 inch', '732393', 2, 1116, '106.29 (5%)', 2232],
    ['Cast Iron Dosa Tawa Round 11 inch', '732393', 2, 8906, '848.19 (5%)', 17812],
    ['Butterfly PESTLE -3J 750W', '85094010', 3, 3250, '1,487.29 (18%)', 9750],
    ['Butterfly Flora 2.0Ltrs TtWG', '85094010', 2, 3500, '1,067.80 (18%)', 7000],
    ['Butterfly Flora Plus 2.0Ltrs TtWG', '', 1, 3845, '586.53 (18%)', 3845],
    ['RHINO D/B LPG STOVE', '73211110', 4, 2120, '1,293.56 (18%)', 8480],
    ['Butterfly Rhino 500W', '85094010', 1, 2150, '327.97 (18%)', 2150]
  ];
  const ocrLines = sourceRows.map(([name, hsn, quantity, rate, gst, total], index) => {
    const y = 2500 - index * 70;
    const words = [
      { text: String(index + 1), bbox: { x0: 24, y0: y - 15, x1: 35, y1: y + 15 } },
      { text: name, bbox: { x0: 90, y0: y - 18, x1: 490, y1: y + 18 } },
      ...(hsn ? [{ text: hsn, bbox: { x0: 510, y0: y - 15, x1: 590, y1: y + 15 } }] : []),
      { text: String(quantity), bbox: { x0: 820, y0: y - 15, x1: 840, y1: y + 15 } },
      { text: rate.toLocaleString('en-IN'), bbox: { x0: 900, y0: y - 15, x1: 980, y1: y + 15 } },
      { text: `₹ ${gst}`, bbox: { x0: 1080, y0: y - 15, x1: 1220, y1: y + 15 } },
      { text: `₹ ${total.toLocaleString('en-IN')}`, bbox: { x0: 1300, y0: y - 15, x1: 1380, y1: y + 15 } }
    ];
    return { words, baseline: { y0: y } };
  });
  const items = supplierPdfOcrWordsToItems([], { height: 4153 }, 3, ocrLines);
  const recovered = parseSupplierOcrRows([items]);
  assert.equal(recovered.length, 19);
  assert.equal(recovered.reduce((sum, line) => sum + line.quantity, 0), 45);
  assert.equal(recovered.reduce((sum, line) => sum + line.unitCost * line.quantity, 0), 144415);
  assert.equal(recovered[0].gstRate, 18);
  assert.equal(recovered[0].unitCostIncludesGst, true);
  assert.equal(recovered[9].gstRate, 5);
  assert.equal(recovered[9].hsn, '732393');

  const alignedItems = sourceRows.flatMap(([name, hsn, quantity, rate, gst, total], index) => {
    const y = 1100 - index * 25;
    return [
      textItem(String(index + 1), 10, y), textItem(name, 40, y),
      ...(hsn ? [textItem(hsn, 210, y)] : []), textItem(String(quantity), 337, y),
      textItem(String(rate), 382, y), textItem(gst, 455, y), textItem(String(total), 540, y)
    ];
  });
  alignedItems.push(textItem('Total 45 144415', 540, 600));
  const tableRows = parseSupplierOcrInvoiceTable([alignedItems]);
  assert.equal(tableRows.length, 19);
  assert.equal(tableRows.reduce((sum, line) => sum + line.quantity, 0), 45);
  assert.equal(tableRows.reduce((sum, line) => sum + line.unitCost * line.quantity, 0), 144415);
  assert.equal(tableRows[0].unitCostIncludesGst, true);
});

test('keeps wrapped OCR descriptions with the centered quantity and cost row', () => {
  const line = (pdfY, entries) => ({
    baseline: { y0: 1000 - pdfY },
    words: entries.map(([text, x]) => ({ text, bbox: { x0: x, y0: 1000 - pdfY - 8, x1: x + 40, y1: 1000 - pdfY + 8 } }))
  });
  const ocrLines = [
    line(900, [['Item Name', 100], ['Quantity', 700], ['Price/Unit', 800], ['GST', 900], ['Amount', 1050]]),
    line(800, [['Triply Kadai with stainless steel lid', 100]]),
    line(760, [['2', 700], ['1,705.00', 800], ['162.38 (5%)', 900], ['3,410.00', 1050]]),
    line(740, [['24cm premium quality', 100]]),
    line(680, [['Butterfly mixer grinder', 100]]),
    line(640, [['1', 700], ['3,667.00', 800], ['559.38 (18%)', 900], ['3,667.00', 1050]]),
    line(500, [['Total', 100], ['7,077.00', 1050]])
  ];
  const items = supplierPdfOcrWordsToItems([], { height: 1000 }, 1, ocrLines);
  const parsed = parseSupplierPdfItems(items);
  assert.equal(parsed.lines.length, 2);
  assert.equal(parsed.lines[0].name, 'Triply Kadai with stainless steel lid 24cm premium quality');
  assert.equal(parsed.lines[0].quantity, 2);
  assert.equal(parsed.lines[0].unitCost, 1705);
  assert.equal(parsed.lines[0].gstRate, 5);
  assert.equal(parsed.lines[0].unitCostIncludesGst, true);
  assert.equal(parsed.lines[1].name, 'Butterfly mixer grinder');
});

test('recovers OCR numeric rows when the quantity baseline has no description words', () => {
  const line = (pdfY, entries) => ({
    baseline: { y0: 1000 - pdfY },
    words: entries.map(([text, x]) => ({ text, bbox: { x0: x, y0: 1000 - pdfY - 8, x1: x + 40, y1: 1000 - pdfY + 8 } }))
  });
  const items = supplierPdfOcrWordsToItems([], { height: 1000 }, 1, [
    line(820, [['Triply Kadai with stainless steel lid', 100]]),
    line(790, [['24cm premium quality', 100]]),
    line(760, [['2', 700], ['1,705.00', 800], ['162.38 (5%)', 900], ['3,410.00', 1050]]),
    line(700, [['Mixer Grinder 750W', 100], ['1', 700], ['3,667.00', 800], ['559.38 (18%)', 900], ['3,667.00', 1050]])
  ]);
  const recovered = parseSupplierOcrRows([items]);
  assert.equal(recovered.length, 2);
  assert.match(recovered[0].name, /Triply Kadai.*24cm premium quality/);
  assert.equal(recovered[0].quantity, 2);
  assert.equal(recovered[0].unitCost, 1705);
  assert.equal(recovered[0].gstRate, 5);
});

test('recovers product rows from OCR when an invoice table header is unreadable', () => {
  const ocrPage = [
    textItem('CROMPTON', 40, 680), textItem('CF', 110, 680), textItem('SEA', 135, 680), textItem('WIND', 165, 680),
    textItem('8', 320, 680), textItem('1211.86', 410, 680), textItem('11439.96', 590, 680),
    textItem('43', 40, 650), textItem('LED', 60, 650), textItem('TV', 88, 650), textItem('MASQITOBAT/30', 112, 650),
    textItem('1', 320, 650), textItem('5593.22', 410, 650), textItem('6600', 590, 650),
    textItem('Grand Total', 40, 610), textItem('18039.96', 590, 610)
  ];
  const result = parseSupplierOcrRows([ocrPage]);
  assert.equal(result.length, 2);
  assert.equal(result[0].name, 'CROMPTON CF SEA WIND');
  assert.equal(result[0].quantity, 8);
  assert.equal(result[0].unitCost, 1430);
  assert.equal(result[1].name, '43 LED TV MASQITOBAT/30');
  assert.equal(result[1].quantity, 1);
  assert.equal(result[1].unitCost, 6600);
  assert.equal(result[1].extractionConfidence, 'review');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { getInvoicePrintLayout } from '../src/utils/printLayout.js';
import { escapeHtml } from '../src/utils/htmlEscaping.js';

const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');
const printTemplates = readFileSync(new URL('../src/components/PrintTemplates.jsx', import.meta.url), 'utf8');
const dashboard = readFileSync(new URL('../src/components/ExecutiveDashboard.jsx', import.meta.url), 'utf8');

test('A4 invoice print isolates the app and constrains the document to one page', () => {
  assert.match(printTemplates, /createPortal\(\(/);
  assert.match(css, /body\.print-document-mode > #root\s*\{[^}]*display:\s*none/s);
  assert.match(css, /\.print-container\.print-invoice-a4\s*\{[^}]*page:\s*invoice-a4/s);
  assert.match(css, /\.print-container\.print-invoice-a4\s*\{[^}]*height:\s*286mm/s);
  assert.match(css, /\.invoice-a4-sheet\s*\{[^}]*zoom:\s*var\(--invoice-print-zoom/s);
  assert.match(printTemplates, /getInvoicePrintLayout\(contentHeight, printableHeight\)/);
  assert.match(css, /print-invoice-a4-multipage-mode \.invoice-a4-sheet\s*\{[^}]*overflow:\s*visible/s);
});

test('long invoices paginate at readable size instead of being clipped or shrunk', () => {
  const shortBill = getInvoicePrintLayout(1100, 1000);
  const longBill = getInvoicePrintLayout(10000, 1000);
  const invoice200LineBill = getInvoicePrintLayout((200 * 38) + (12 * 18), 1000);

  assert.deepEqual(shortBill, { multipage: false, zoom: 1000 / 1100 });
  assert.deepEqual(longBill, { multipage: true, zoom: 1 });
  assert.deepEqual(invoice200LineBill, { multipage: true, zoom: 1 });
  assert.match(css, /print-invoice-a4-multipage-mode \.print-container\.print-invoice-a4\s*\{[^}]*overflow:\s*visible/s);
  assert.match(css, /print-invoice-a4-multipage-mode \.invoice-a4-sheet table\s*\{[^}]*break-inside:\s*auto/s);
  assert.match(css, /print-invoice-a4-multipage-mode \.invoice-a4-sheet thead\s*\{[^}]*table-header-group/s);
  assert.match(css, /print-invoice-a4-multipage-mode \.invoice-a4-sheet tr\s*\{[^}]*break-inside:\s*auto/s);
});

test('warranty and guarantee text remains literal and preserves line breaks in downloaded invoices', () => {
  const warranty = '1 Year Guarantee\nCovers <parts> & labor';
  assert.equal(escapeHtml(warranty), '1 Year Guarantee\nCovers &lt;parts&gt; &amp; labor');

  const invoiceHub = readFileSync(new URL('../src/components/InvoicesHub.jsx', import.meta.url), 'utf8');
  assert.match(invoiceHub, /white-space: pre-wrap; overflow-wrap: anywhere;[^\n]*\$\{escapeHtml\(it\.warranty\)\}/);
  assert.match(invoiceHub, /\$\{escapeHtml\(inv\.warrantyNotes\)\}/);
});

test('day report print reveals the dashboard and hides its action buttons', () => {
  assert.match(dashboard, /dashboard-report-print/);
  assert.match(dashboard, /dashboard-report-no-print/);
  assert.match(css, /body\.dashboard-report-print-mode \.dashboard-report-print,\s*body\.dashboard-report-print-mode \.dashboard-report-print \*/);
  assert.match(css, /\.dashboard-report-no-print\s*\{\s*display:\s*none/s);
});

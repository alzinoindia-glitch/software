Warning: truncated output (original token count: 31509)
Total output lines: 1635

import { getLocalDateString } from '../utils/dateUtils';
import React, { useMemo, useState } from 'react';
import { 
  Receipt, 
  Truck, 
  Plus, 
  Trash2, 
  TrendingDown, 
  Search, 
  IndianRupee,
  Calendar,
  Building2,
  FileCheck,
  ChevronDown,
  X
} from 'lucide-react';
import { isImeiTrackedCategory } from '../utils/customTaxonomy';
import { getSupplierBillDocument, saveSupplierBillDocument } from '../utils/supplierBillStore';
import { getPurchaseCostBreakdown, getSalePriceBreakdown } from '../utils/gstPricing';
import { countUniqueSupplierBills, getNetSupplierAllocations } from '../utils/supplierAccounting';
import { applySupplierPayment } from '../utils/supplierPayments';
import { findMatchingInventoryVariant } from '../utils/inventoryVariantMatch';
import { parseSupplierOcrRows, parseSupplierPdfPages, supplierPdfOcrWordsToItems } from '../utils/supplierPdfParser';
import { getSupplierLineIdentifiers, normalizeSupplierLineIdentifiers, parseSupplierIdentifierList, validateSupplierLineIdentifiers } from '../utils/supplierIdentifiers';

const newInwardLine = () => ({ id: `LINE-${Date.now()}-${Math.random()}`, productId: '', quantity: '1', unitCost: '', unitCostIncludesGst: null, sellPrice: '', sellPriceIncludesGst: true, billGstRate: null, isNewProduct: false, newProductName: '', newProductCategory: '', newProductBrand: '', newProductHsn: '', newProductMrp: '', newProductGstRate: '', identifiers: [], imei1Values: [], imei2Values: [] });
const productGstRate = product => Math.max(0, Number(product?.gstRate ?? (product?.isGst ? 18 : 0)) || 0);
const normalizedHeader = value => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const getCell = (row, ...names) => {
  const keys = Object.keys(row || {});
  const key = keys.find(candidate => names.includes(normalizedHeader(candidate)));
  return key ? row[key] : '';
};
const parseGstFlag = value => {
  const normalized = String(value ?? '').trim().toLowerCase();
  if (/^(yes|true|1|included|inclusive|incl|with gst)$/.test(normalized)) return true;
  if (/^(no|false|0|excluded|exclusive|excl|without gst|gst extra)$/.test(normalized)) return false;
  return null;
};
const inferGstInclusionFromRow = row => {
  const entries = Object.entries(row || {}).map(([key, value]) => [normalizedHeader(key), value]);
  const explicitFlag = entries.find(([key]) => ['gstincluded', 'taxincluded', 'priceincludesgst', 'unitcostincludesgst', 'costincludesgst'].includes(key));
  if (explicitFlag) {
    const parsed = parseGstFlag(explicitFlag[1]);
    if (parsed !== null) return parsed;
  }
  if (entries.some(([key]) => ['taxablevalue', 'unitcostexcludinggst', 'costexcludinggst', 'priceexcludinggst', 'baseratebeforetax'].includes(key))) return false;
  return null;
};
const inferGstRateFromRow = row => {
  const value = getCell(row, 'gstrate', 'taxrate', 'gstpercent', 'taxpercent');
  const match = String(value ?? '').match(/\d+(?:\.\d+)?/);
  return match ? Number(match[0]) : null;
};
const inferGstInclusionFromText = text => {
  const normalized = String(text || '').toLowerCase().replace(/\s+/g, ' ');
  if (/\b(inclusive of|includes?|included in|incl\.?\s*)\s*(all\s+)?(applicable\s+)?(gst|tax(?:es)?)\b|\b(gst|tax)\s+(is\s+)?included\b|\b(?:gst|tax)\s+inclusive\b/.test(normalized)) return true;
  if (/\b(exclusive of|excludes?|excluding|plus|extra)\s*(all\s+)?(applicable\s+)?(gst|tax(?:es)?)\b|\b(gst|tax)\s+(will be\s+)?charged extra\b/.test(normalized)) return false;
  return null;
};
const readScannedSupplierPdf = async (pdf, onProgress) => {
  if (pdf.numPages > 20) throw new Error('This bill has more than 20 pages. Split it into smaller files or enter the remaining lines manually.');
  const { createWorker } = await import('tesseract.js');
  let worker;
  try {
    worker = await createWorker('eng', 1, {
      logger: message => {
        if (message.status === 'recognizing text' && Number.isFinite(message.progress)) {
          onProgress(`Reading scanned bill: ${Math.round(message.progress * 100)}%`);
        } else if (message.status) {
          onProgress(`Preparing bill reader: ${message.status}`);
        }
      }
    });
    const pages = [];
    for (let index = 1; index <= pdf.numPages; index++) {
      onProgress(`Scanning bill page ${index} of ${pdf.numPages}…`);
      const page = await pdf.getPage(index);
      const scale = 2;
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) throw new Error('Could not prepare a page for OCR on this device.');
      await page.render({ canvasContext: context, viewport }).promise;
      const { data } = await worker.recognize(canvas);
      pages.push(supplierPdfOcrWordsToItems(data.words, viewport, scale));
      canvas.width = 0;
      canvas.height = 0;
    }
    return pages;
  } finally {
    if (worker) await worker.terminate();
  }
};
export default function ExpenseSupplier({ 
  initialSubTab = 'expenses',
  expenses, 
  setExpenses, 
  suppliers, 
  setSuppliers, 
  inventory, 
  setInventory, 
  invoices = [],
  role 
}) {
  const [activeSubTab, setActiveSubTab] = useState(initialSubTab); // expenses | suppliers
  
  // Expense form state
  const [showExpenseModal, setShowExpenseModal] = useState(false);
  const [expCategory, setExpCategory] = useState('Tea & Refreshments');
  const [expPayeeName, setExpPayeeName] = useState('');
  const [expAmount, setExpAmount] = useState('');
  const [expNotes, setExpNotes] = useState('');
  const [expPaidBy, setExpPaidBy] = useState('Cash');

  // Supplier form state
  const [showSupplierModal, setShowSupplierModal] = useState(false);
  const [editingSupplierId, setEditingSupplierId] = useState('');
  const [supplierSearch, setSupplierSearch] = useState('');
  const [selectedSupplierProfileId, setSelectedSupplierProfileId] = useState('');
  const [supplierReorderLines, setSupplierReorderLines] = useState([]);
  const [reorderProductId, setReorderProductId] = useState('');
  const [reorderQuantity, setReorderQuantity] = useState('1');
  const [suppName, setSuppName] = useState('');
  const [suppContact, setSuppContact] = useState('');
  const [suppPhone, setSuppPhone] = useState('');
  const [suppCity, setSuppCity] = useState('');
  const [suppGstin, setSuppGstin] = useState('');

  // Stock Purchase Inward state
  const [showInwardModal, setShowInwardModal] = useState(false);
  const [selectedSupplierId, setSelectedSupplierId] = useState('');
  const [inwardItems, setInwardItems] = useState([newInwardLine()]);
  const [supplierProductSearch, setSupplierProductSearch] = useState({});
  const [inwardDocument, setInwardDocument] = useState(null);
  const [inwardGstHint, setInwardGstHint] = useState(null);
  const [isImportingBill, setIsImportingBill] = useState(false);
  const [inwardImportStatus, setInwardImportStatus] = useState('');
  const [inwardInvoiceNumber, setInwardInvoiceNumber] = useState('');
  const [inwardDate, setInwardDate] = useState(getLocalDateString());
  const [supplierBillFilter, setSupplierBillFilter] = useState('all');
  const [editingBillId, setEditingBillId] = useState('');
  const [showSupplierPaymentModal, setShowSupplierPaymentModal] = useState(false);
  const [supplierPaymentAmount, setSupplierPaymentAmount] = useState('');
  const [supplierPaymentMode, setSupplierPaymentMode] = useState('Cash');
  const [supplierPaymentReference, setSupplierPaymentReference] = useState('');
  const [supplierPaymentNote, setSupplierPaymentNote] = useState('');

  const expenseCategories = [
    'Shop Rent',
    'Electricity Bill',
    'Tea & Refreshments',
    'Staff Salary',
    'Repair Tools & Consumables',
    'Courier & Freight',
    'Internet & Telephone',
    'Cleaning & Maintenance',
    'Marketing & Banners',
    'Miscellaneous',
    'Other'
  ];
  const expenseNeedsPayeeName = ['Staff Salary', 'Other', 'Miscellaneous'].includes(expCategory);

  // Calculations
  const totalExpenses = expenses.reduce((sum, e) => sum + (e.amount || 0), 0);

  const handleAddExpense = (e) => {
    e.preventDefault();
    if (!expAmount || (expenseNeedsPayeeName && !expPayeeName.trim())) return;

    const newExp = {
      id: `EXP-${Date.now().toString().slice(-4)}`,
      date: getLocalDateString(),
      category: expCategory,
      payeeName: expenseNeedsPayeeName ? expPayeeName.trim() : '',
      amount: parseFloat(expAmount),
      notes: expNotes.trim() || expCategory,
      paidBy: expPaidBy,
    };

    setExpenses(prev => [newExp, ...prev]);
    setShowExpenseModal(false);
    setExpAmount('');
    setExpPayeeName('');
    setExpNotes('');
  };

  const handleDeleteExpense = (id) => {
    if (role !== 'admin') {
      alert("Only Admin can delete expense records.");
      return;
    }
    setExpenses(prev => prev.filter(e => e.id !== id));
  };

  const handleAddSupplier = (e) => {
    e.preventDefault();
    if (!suppName || !suppPhone) return;

    const phoneDigits = String(suppPhone).replace(/\D/g, '').slice(-10);
    const existingSupplier = suppliers.find(supplier => supplier.id !== editingSupplierId && (() => {
      const existingDigits = String(supplier.phone || '').replace(/\D/g, '').slice(-10);
      return phoneDigits && existingDigits === phoneDigits;
    })());
    if (existingSupplier) {
      alert(`${existingSupplier.name} is already in the supplier directory. Please use that existing supplier.`);
      return;
    }

    const supplierData = {
      name: suppName.trim(),
      contactPerson: suppContact.trim(),
      phone: suppPhone.trim(),
      city: suppCity.trim() || 'Hyderabad',
      gstin: suppGstin.trim(),
    };

    if (editingSupplierId) setSuppliers(prev => prev.map(supplier => supplier.id === editingSupplierId ? { ...supplier, ...supplierData } : supplier));
    else setSuppliers(prev => [{ id: `SUPP-${Date.now()}`, ...supplierData, balancePayable: 0, purchaseBills: [], payments: [] }, ...prev]);
    setShowSupplierModal(false);
    setEditingSupplierId('');
    setSuppName('');
    setSuppContact('');
    setSuppPhone('');
    setSuppCity('');
    setSuppGstin('');
  };

  const editSupplier = supplier => {
    setEditingSupplierId(supplier.id);
    setSuppName(supplier.name || '');
    setSuppContact(supplier.contactPerson || '');
    setSuppPhone(supplier.phone || '');
    setSuppCity(supplier.city || '');
    setSuppGstin(supplier.gstin || '');
    setShowSupplierModal(true);
  };

  const updateInwardLine = (lineId, updates) => setInwardItems(previous => previous.map(line => line.id === lineId ? { ...line, ...updates } : line));

  const editSupplierBill = (supplierId, bill) => {
    if (role !== 'admin') return;
    const lines = (bill.lines?.length ? bill.lines : [{
      productId: bill.productId, productName: bill.productName, quantity: bill.quantity, unitCost: bill.unitCost,
      identifiers: bill.identifiers || [], imei1Values: bill.imei1Values || [], imei2Values: bill.imei2Values || []
    }]).map(line => ({
      ...newInwardLine(), productId: line.productId || '', quantity: String(line.quantity || 1), unitCost: String(line.unitCostEntered ?? line.unitCost ?? ''), unitCostIncludesGst: line.unitCostIncludesGst !== false,
      sellPrice: String(inventory.find(item => String(item.id) === String(line.productId))?.sellPrice ?? ''),
      sellPriceIncludesGst: line.sellPriceIncludesGst ?? inventory.find(item => String(item.id) === String(line.productId))?.sellPriceIncludesGst ?? true,
      identifiers: [...(line.identifiers || [])], imei1Values: [...(line.imei1Values || [])], imei2Values: [...(line.imei2Values || [])], importedName: line.productName || ''
    }));
    setEditingBillId(bill.id);
    setSelectedSupplierId(supplierId);
    setInwardInvoiceNumber(bill.invoiceNumber || '');
    setInwardDate(bill.date || getLocalDateString());
    setInwardItems(lines.length ? lines : [newInwardLine()]);
    setInwardDocument(null);
    setInwardGstHint(null);
    setShowInwardModal(true);
  };

  const handleBillFile = async file => {
    if (!file) return;
    setInwardDocument(file);
    setInwardGstHint(null);
    setIsImportingBill(true);
    setInwardImportStatus('Reading supplier bill…');
    if (/\.pdf$/i.test(file.name)) {
      try {
        if (file.size > 30 * 1024 * 1024) throw new Error('PDF is over 30 MB. Compress it or add the bill lines manually.');
        const [pdfjs, workerUrl] = await Promise.all([
          import('pdfjs-dist/build/pdf.mjs'),
          import('pdfjs-dist/build/pdf.worker.min.mjs?url')
        ]);
        pdfjs.GlobalWorkerOptions.workerSrc = workerUrl.default;
        const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
        const pageContents = await Promise.all(Array.from({ length: pdf.numPages }, async (_, index) => {
          const page = await pdf.getPage(index + 1);
          const content = await page.getTextContent();
          return content.items;
        }));
        let parsed = parseSupplierPdfPages(pageContents);
        let scannedOcrUsed = false;
        let recognizedPages = pageContents;
        if (!parsed.lines.length) {
          scannedOcrUsed = true;
          setInwardImportStatus('Product table not found. Starting on-device text recognition…');
          recognizedPages = await readScannedSupplierPdf(pdf, setInwardImportStatus);
          parsed = parseSupplierPdfPages(recognizedPages);
          if (!parsed.lines.length) {
            const recoveredLines = parseSupplierOcrRows(recognizedPages);
            if (recoveredLines.length) parsed = { ...parsed, lines: recoveredLines };
          }
        }
        const billText = recognizedPages.flat().map(item => item.str || '').join(' ');
        const detected = parsed.includesGst ?? inferGstInclusionFromText(billText);
        if (parsed.invoiceNumber) setInwardInvoiceNumber(parsed.invoiceNumber);
        if (parsed.invoiceDate) setInwardDate(parsed.invoiceDate);
        if (parsed.lines.length) {
          const lines = parsed.lines.map(parsedLine => {
            const product = findMatchingInventoryVariant(inventory, { name: parsedLine.name });
            const mobile = isImeiTrackedCategory(product?.category);
            return {
              ...newInwardLine(),
              productId: product?.id || '',
              importedName: parsedLine.name,
              importedHsn: parsedLine.hsn,
              quantity: String(parsedLine.quantity),
              unitCost: String(Math.round(parsedLine.unitCost * 100) / 100),
              newProductName: parsedLine.name,
              newProductHsn: parsedLine.hsn,
              newProductGstRate: parsedLine.gstRate == null ? '' : String(parsedLine.gstRate),
              billGstRate: parsedLine.gstRate,
              identifiers: mobile ? [] : (parsedLine.identifiers || []),
              imei1Values: [...(parsedLine.imei1Values || []), ...(mobile ? (parsedLine.identifiers || []) : [])],
              imei2Values: parsedLine.imei2Values || [],
              unitCostIncludesGst: detected,
              gstInclusionSource: detected === null ? 'admin review required' : 'uploaded PDF'
            };
          });
          setInwardItems(lines);
          setInwardGstHint(detected === null ? null : { includesGst: detected, source: 'uploaded PDF' });
          alert(`${scannedOcrUsed ? 'Recognized' : 'Read'} ${lines.length} product line(s) from the ${scannedOcrUsed ? 'scanned PDF' : 'PDF'}. OCR estimates need careful review: verify every name, HSN, quantity, cost and GST setting, then match each product or choose “Add a new product”. Nothing is added to inventory until you submit the bill.`);
        } else {
          alert(parsed.hasSelectableText
            ? 'The PDF contains selectable text, but its product table could not be identified. Add bill lines manually or upload an Excel/CSV file.'
            : 'The scanned PDF could not be read confidently. Add bill lines manually or upload an Excel/CSV file; no inventory was changed.');
        }
      } catch (error) {
        console.error('Could not read supplier bill PDF:', error);
        alert(`Could not read this PDF: ${error.message || 'the file may be damaged or unsupported'}. You can still enter the bill lines manually.`);
      } finally {
        setIsImportingBill(false);
        setInwardImportStatus('');
      }
      return;
    }
    if (!/\.(xlsx|xls|csv)$/i.test(file.name)) { setIsImportingBill(false); setInwardImportStatus(''); return; }
    try {
      const XLSX = await import('xlsx');
      const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array' });
      const worksheet = workbook.Sheets[workbook.SheetNames[0]];
      const rows = XLSX.utils.sheet_to_json(worksheet, { defval: '' });
      const billNo = rows[0] && getCell(rows[0], 'invoicenumber', 'invoiceno', 'billnumber', 'billno');
      if (billNo) setInwardInvoiceNumber(String(billNo));
      const lines = rows.map(row => {
        const productName = String(getCell(row, 'product', 'productname', 'item', 'itemname', 'model', 'description') || '').trim();
        const product = findMatchingInventoryVariant(inventory, {
          name: productName,
          category: getCell(row, 'category'),
          brand: getCell(row, 'brand'),
          model: getCell(row, 'model'),
          ram: getCell(row, 'ram', 'memory'),
          storage: getCell(row, 'storage', 'capacity', 'rom'),
          color: getCell(row, 'color', 'colour')
        });
        const list = value => String(value || '').split(/[\n,;]+/).map(value => value.trim()).filter(Boolean);
        let imei1Values = list(getCell(row, 'imei1', 'imei'));
        const imei2Values = list(getCell(row, 'imei2'));
        const identifiers = list(getCell(row, 'serialnumbers', 'serialnumber', 'serialno', 'serial'));
        const genericIds = list(getCell(row, 'imeis'));
        if (product && isImeiTrackedCategory(product.category) && !imei1Values.length) imei1Values = genericIds;
        else if (!identifiers.length) identifiers.push(...genericIds);
        return {
          ...newInwardLine(),
          productId: product?.id || '',
          quantity: String(Number(getCell(row, 'quantity', 'qty', 'units', 'pcs')) || 1),
          unitCost: String(Number(getCell(row, 'unitcost', 'purchasecost', 'cost', 'rate', 'purchaseprice')) || ''),
          unitCostIncludesGst: inferGstInclusionFromRow(row),
          gstInclusionSource: inferGstInclusionFromRow(row) === null ? 'unknown' : 'uploaded spreadsheet',
          identifiers,
          imei1Values,
          imei2Values,
          importedName: productName,
          billGstRate: inferGstRateFromRow(row)
        };
      }).filter(line => line.importedName || line.productId);
      if (!lines.length) throw new Error('No product rows were found. Use Product, Quantity, and Unit Cost columns.');
      setInwardItems(lines);
      const detectedGstLines = lines.filter(line => line.unitCostIncludesGst !== null).length;
      alert(`Imported ${lines.length} bill line(s).${detectedGstLines ? ` GST inclusion was detected on ${detectedGstLines} line(s); please verify it against the bill.` : ''} Match any product names that were not recognized.`);
    } catch (error) {
      alert(`Could not read this bill spreadsheet: ${error.message || 'check the file format'}`);
    } finally {
      setIsImportingBill(false);
      setInwardImportStatus('');
    }
  };

  const handleStockInward = async (e) => {
    e.preventDefault();
    if (!selectedSupplierId || !inwardItems.length) return;
    const validLines = inwardItems.map((line, index) => {
      const quantity = Number.parseInt(line.quantity, 10);
      const unitCost = Number.parseFloat(line.unitCost);
      if (!line.isNewProduct) {
        const storedProduct = inventory.find(item => String(item.id) === String(line.productId));
        const billGstRate = Number.isFinite(Number(line.billGstRate)) && line.billGstRate !== null && line.billGstRate !== '' ? Number(line.billGstRate) : null;
        const product = storedProduct && billGstRate !== null
          ? { ...storedProduct, gstRate: billGstRate, isGst: billGstRate > 0, hsn: line.importedHsn || storedProduct.hsn }
          : storedProduct;
        const identifierFields = normalizeSupplierLineIdentifiers(line, isImeiTrackedCategory(product?.category));
        return {
          ...identifierFields,
          quantity,
          unitCost,
          product,
          sellPrice: line.sellPrice || String(product?.sellPrice ?? ''),
          sellPriceIncludesGst: line.sellPriceIncludesGst ?? product?.sellPriceIncludesGst ?? true
        };
      }
      const newProductGstRate = line.newProductGstRate === '' ? null : Number(line.newProductGstRate);
      if (!Number.isFinite(newProductGstRate)) return { ...line, quantity, unitCost, product: null };
      const proposedProduct = {
        id: line.productId || `PROD-SUPP-${Date.now()}-${index}`,
        name: String(line.newProductName || line.importedName || '').trim(),
        category: String(line.newProductCategory || '').trim(),
        brand: String(line.newProductBrand || '').trim() || 'General',
        hsn: String(line.newProductHsn || line.importedHsn || '').trim(),
        model: String(line.newProductModel || '').trim(),
        ram: String(line.newProductRam || '').trim(),
        storage: String(line.newProductStorage || '').trim(),
        color: String(line.newProductColor || '').trim(),
        sellPrice: Number(line.sellPrice) || 0,
        sellPriceIncludesGst: line.sellPriceIncludesGst !== false,
        mrp: Number(line.newProductMrp) || Number(line.sellPrice) || 0,
        gstRate: newProductGstRate,
        isGst: newProductGstRate > 0,
        stock: 0, lowStockThreshold: 2, rack: 'R-01', bin: 'B-01', locations: [],
        units: [], imeis: [], serialNumbers: [], barcodes: [], status: 'Active', isPublished: false,
        supplierId: selectedSupplierId,
        supplierName: suppliers.find(supplier => String(supplier.id) === String(selectedSupplierId))?.name || ''
      };
      const matchedProduct = findMatchingInventoryVariant(inventory, proposedProduct);
      if (matchedProduct) return { ...normalizeSupplierLineIdentifiers(line, isImeiTrackedCategory(matchedProduct.category)), productId: matchedProduct.id, isNewProduct: false, quantity, unitCost, product: matchedProduct };
      return { ...normalizeSupplierLineIdentifiers(line, isImeiTrackedCategory(proposedProduct.category)), productId: proposedProduct.id, quantity, unitCost, product: proposedProduct };
    });
    if (validLines.some(line => !line.product || (line.isNewProduct && (!line.product.name || !line.product.category)) || !Number.isInteger(line.quantity) || line.quantity < 1 || !Number.isFinite(line.unitCost) || line.unitCost <= 0)) {
      alert('Choose an inventory product or enter a name and category for each new product, then enter a valid quantity and unit cost.');
      return;
    }
    if (validLines.some(line => !Number.isFinite(Number(line.sellPrice)) || Number(line.sellPrice) <= 0)) {
      alert('Enter a selling price for every bill product. Existing products are prefilled; new products need a price before they can be added to inventory.');
      return;
    }
    if (validLines.some(line => productGstRate(line.product) > 0 && line.unitCostIncludesGst !== true && line.unitCostIncludesGst !== false)) {
      alert('Choose whether GST is already included in each purchase cost before adding the bill.');
      return;
    }
    if (validLines.some(line => line.identifiers.length > line.quantity || line.imei1Values.length > line.quantity || line.imei2Values.length > line.quantity)) {
      alert('A bill line has more identifiers than received units. Check the spreadsheet quantity and serial/IMEI columns.');
      return;
    }
    const existingSupplier = suppliers.find(s => s.id === selectedSupplierId);
    const existingBill = editingBillId ? existingSupplier?.purchaseBills?.find(bill => bill.id === editingBillId) : null;
    if (editingBillId && (!existingBill || role !== 'admin')) return;
    const oldBillIdentifiers = new Set((existingBill?.lines || []).flatMap(line => getSupplierLineIdentifiers(line, isImeiTrackedCategory(inventory.find(item => String(item.id) === String(line.productId))?.category)).map(value => String(value).trim().toLowerCase())));
    const existingIdentifiers = inventory.flatMap(item => [
      ...(item.units || []).filter(unit => unit.supplierBillId !== editingBillId).flatMap(unit => [unit.imei1, unit.imei2, unit.imei, unit.serialNumber]),
      ...(item.imeis || []), ...(item.serialNumbers || [])
    ]).filter(value => value && !oldBillIdentifiers.has(String(value).trim().toLowerCase()));
    const seenBillIdentifiers = new Set();
    for (const line of validLines) {
      const trackedByImei = isImeiTrackedCategory(line.product.category);
      const issue = validateSupplierLineIdentifiers({ line, quantity: line.quantity, imeiTracked: trackedByImei, existingIdentifiers: [...existingIdentifiers, ...seenBillIdentifiers] });
      if (issue) { alert(`${line.product.name}: ${issue}`); return; }
      getSupplierLineIdentifiers(line, trackedByImei).forEach(value => seenBillIdentifiers.add(String(value).trim().toLowerCase()));
    }
    const invoiceNumber = inwardInvoiceNumber.trim() || existingBill?.invoiceNumber || `SUP-${Date.now().toString().slice(-6)}`;
    const billId = editingBillId || `BILL-${Date.now()}`;
    const duplicateBill = (existingSupplier?.purchaseBills || []).some(bill => bill.id !== billId && String(bill.invoiceNumber || '').trim().toLowerCase() === invoiceNumber.toLowerCase());
    if (duplicateBill) { alert('This supplier already has a bill with that invoice number.'); return; }
    const billLines = validLines.map(line => {
      const gstRate = productGstRate(line.product);
      const cost = getPurchaseCostBreakdown(line.unitCost, gstRate, line.unitCostIncludesGst);
      return {
      productId: line.productId,
      productName: line.product.name,
      brand: line.product.brand || '',
      quantity: line.quantity,
      unitCost: cost.gross,
      unitCostEntered: line.unitCost,
      unitCostIncludesGst: Boolean(line.unitCostIncludesGst),
      gstRate,
      hsn: String(line.importedHsn || line.newProductHsn || line.product.hsn || '').trim(),
      taxableUnitCost: cost.taxable,
      gstUnitAmount: cost.gst,
      totalAmount: Math.round((cost.gross * line.quantity + Number.EPSILON) * 100) / 100,
      taxableAmount: Math.round((cost.taxable * line.quantity + Number.EPSILON) * 100) / 100,
      gstAmount: Math.round((cost.gst * line.quantity + Number.EPSILON) * 100) / 100,
      sellPrice: Number(line.sellPrice) || 0,
      sellPriceIncludesGst: Boolean(line.sellPriceIncludesGst),
      identifiers: [...new Set([...(line.identifiers || []), ...(line.imei1Values || []), ...(line.imei2Values || [])])],
      imei1Values: [...new Set(line.imei1Values || [])],
      imei2Values: [...new Set(line.imei2Values || [])]
      };
    });
    const billTotal = billLines.reduce((sum, line) => sum + line.totalAmount, 0);
    const supplier = suppliers.find(s => s.id === selectedSupplierId);
    if (existingBill && billTotal + 0.01 < Number(existingBill.paidAmount || 0)) {
      alert(`This bill already has ${Number(existingBill.paidAmount).toLocaleString('en-IN')} paid. The edited bill total cannot be lower than the amount already paid.`);
      return;
    }
    if (existingBill) {
      const previousByProduct = new Map();
      (existingBill.lines?.length ? existingBill.lines : [{ productId: existingBill.productId, quantity: existingBill.quantity }]).forEach(line => {
        previousByProduct.set(String(line.productId), (previousByProduct.get(String(line.productId)) || 0) + Number(line.quantity || 0));
      });
      const nextByProduct = new Map();
      billLines.forEach(line => nextByProduct.set(String(line.productId), (nextByProduct.get(String(line.productId)) || 0) + Number(line.quantity || 0)));
      for (const [productId, oldQty] of previousByProduct) {
        const remainingTagged = inventory.find(item => String(item.id) === productId)?.units?.filter(unit => unit.supplierBillId === billId).length || 0;
        const soldOrUntracked = Math.max(0, oldQty - remainingTagged);
        const nextQty = nextByProduct.get(productId) || 0;
        if (nextQty < soldOrUntracked) {
          alert(`This bill supplied ${oldQty} units of a product, but only ${remainingTagged} unsold units can be identified. Keep at least ${soldOrUntracked} units on the edited bill to avoid changing sold stock.`);
          return;
        }
        if (!nextByProduct.has(productId) && soldOrUntracked > 0) {
          alert('A product from this bill has already been sold or cannot be traced to an unsold stock unit. Keep it on the edited bill and adjust its remaining quantity instead.');
          return;
        }
      }
    }
    const attachmentId = inwardDocument ? `SUPDOC-${billId}` : existingBill?.attachment?.id || '';
    try {
      if (inwardDocument) await saveSupplierBillDocument(attachmentId, inwardDocument);
    } catch (error) {
      alert(`Could not save the supplier bill document: ${error.message || 'browser storage unavailable'}`);
      return;
    }
    const bill = {
      id: billId,
      invoiceNumber,
      date: inwardDate,
      productId: billLines.length === 1 ? billLines[0].productId : undefined,
      productName: billLines.length === 1 ? billLines[0].productName : `${billLines.length} products`,
      quantity: billLines.reduce((sum, line) => sum + line.quantity, 0),
      unitCost: billLines.length === 1 ? billLines[0].unitCost : undefined,
      totalAmount: billTotal,
      paidAmount: Number(existingBill?.paidAmount || 0),
      balanceDue: Math.max(0, billTotal - Number(existingBill?.paidAmount || 0)),
      lines: billLines,
      attachment: inwardDocument ? { id: attachmentId, name: inwardDocument.name, type: inwardDocument.type, size: inwardDocument.size } : existingBill?.attachment || null
    };

    const newInventoryProducts = validLines.filter(line => line.isNewProduct).map(line => {
      const purchaseCost = getPurchaseCostBreakdown(line.unitCost, productGstRate(line.product), line.unitCostIncludesGst);
      const imeiTracked = isImeiTrackedCategory(line.product.category);
      const identifiers = imeiTracked ? [...(line.imei1Values || []), ...(line.imei2Values || [])] : (line.identifiers || []);
      const units = Array.from({ length: line.quantity }, (_, index) => ({
        unitId: `UNIT-${billId}-${line.productId}-${index}`,
        ...(imeiTracked ? { ...(line.imei1Values[index] ? { imei1: line.imei1Values[index] } : {}), ...(line.imei2Values[index] ? { imei2: line.imei2Values[index] } : {}) } : (line.identifiers[index] ? { serialNumber: line.identifiers[index] } : {})),
        barcode: `ALZ-${Date.now().toString().slice(-8)}-${String(line.id).slice(-5)}-${index + 1}`,
        rack: 'R-01', bin: 'B-01', status: 'In Stock', supplierId: selectedSupplierId,
        supplierName: supplier?.name || '', supplierBillId: billId,
        purchaseCost: purchaseCost.gross, purchaseCostEntered: line.unitCost,
        purchaseCostIncludesGst: Boolean(line.unitCostIncludesGst), purchaseGstRate: productGstRate(line.product), receivedDate: inwardDate
      }));
      return {
        ...line.product,
        buyPrice: purchaseCost.gross,
        buyCostEntered: line.unitCost,
        buyCostBase: purchaseCost.taxable,
        buyCostGst: purchaseCost.gst,
        buyPriceIncludesGst: Boolean(line.unitCostIncludesGst),
        sellPriceIncludesGst: Boolean(line.sellPriceIncludesGst),
        stock: line.quantity,
        locations: [{ rack: 'R-01', bin: 'B-01', qty: line.quantity }],
        receivedDate: inwardDate,
        createdAt: new Date().toISOString(),
        units,
        imeis: imeiTracked ? identifiers : [],
        serialNumbers: imeiTracked ? [] : identifiers,
        barcodes: units.map(unit => unit.barcode),
        barcode: units[0]?.barcode || '',
        supplierPurchases: [{ supplierId: selectedSupplierId, supplierName: supplier?.name || '', billId, invoiceNumber, date: inwardDate, recordedAt: new Date().toISOString(), quantity: line.quantity, unitCost: purchaseCost.gross, unitCostEntered: line.unitCost, unitCostIncludesGst: Boolean(line.unitCostIncludesGst), gstRate: productGstRate(line.product) }]
      };
    });
    setInventory(prev => [...newInventoryProducts, ...prev.map(item => {
      const oldLines = existingBill ? (existingBill.lines?.length ? existingBill.lines : [{ productId: existingBill.productId, quantity: existingBill.quantity, unitCost: existingBill.unitCost, identifiers: [] }]) : [];
      const previousQty = oldLines.filter(line => String(line.productId) === String(item.id)).reduce((sum, line) => sum + Number(line.quantity || 0), 0);
      const received = billLines.filter(line => String(line.productId) === String(item.id));
      const addedQty = received.reduce((sum, line) => sum + line.quantity, 0);
      if (!received.length && previousQty === 0) return item;
      const imeiTracked = isImeiTrackedCategory(item.category);
      const appendedIdentifiers = received.flatMap(line => isImeiTrackedCategory(item.category)
        ? [...(line.imei1Values || []), ...(line.imei2Values || [])]
        : line.identifiers);
      const existingUnits = Array.isArray(item.units) ? item.units.filter(unit => unit.supplierBillId !== billId) : [];
      const addedUnits = received.flatMap(line => Array.from({ length: line.quantity }, (_, index) => {
        const identifier = line.identifiers[index] || '';
        const imei1 = line.imei1Values[index] || '';
        const imei2 = line.imei2Values[index] || '';
        return {
          unitId: `UNIT-${billId}-${item.id}-${line.id}-${index}`,
          ...(imeiTracked ? { ...(imei1 ? { imei1 } : {}), ...(imei2 ? { imei2 } : {}) } : (identifier ? { serialNumber: identifier } : {})),
          barcode: `ALZ-${Date.now().toString().slice(-8)}-${String(line.id).slice(-5)}-${index + 1}`,
          rack: item.rack || 'R-01',
          bin: item.bin || 'B-01',
          status: 'In Stock',
          supplierId: selectedSupplierId,
          supplierName: supplier?.name || '',
          supplierBillId: billId,
          purchaseCost: line.quantity ? line.totalAmount / line.quantity : line.unitCost,
          purchaseCostEntered: line.unitCostEntered,
          purchaseCostIncludesGst: Boolean(line.unitCostIncludesGst),
          purchaseGstRate: line.gstRate,
          receivedDate: inwardDate
        };
      }));
      const totalReceived = received.reduce((sum, line) => sum + line.totalAmount, 0);
      const latestReceived = received[received.length - 1];
      const oldIdentifiers = oldLines.filter(line => String(line.productId) === String(item.id)).flatMap(line => [...(line.identifiers || []), ...(line.imei1Values || []), ...(line.imei2Values || [])]);
      const newIdentifiers = received.flatMap(line => imeiTracked ? [...(line.imei1Values || []), ...(line.imei2Values || [])] : (line.identifiers || []));
      const oldUnitBarcodes = (item.units || []).filter(unit => unit.supplierBillId === billId).map(unit => unit.barcode).filter(Boolean);
      return {
        ...item,
        ...(!item.hsn && received.some(line => line.hsn) ? { hsn: received.find(line => line.hsn)?.hsn } : {}),
        stock: Math.max(0, (Number(item.stock) || 0) - previousQty + addedQty),
        ...(addedQty ? {
          buyPrice: totalReceived / addedQty,
          buyCostEntered: latestReceived.unitCostEntered,
          buyCostBase: latestReceived.taxableUnitCost,
          buyCostGst: latestReceived.gstUnitAmount,
          buyPriceIncludes…13509 tokens truncated…rid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 10 }}>
              <label style={{ fontSize: '0.78rem', fontWeight: 600 }}>Amount paid (₹) *
                <input className="input-field" type="number" min="0.01" max={selectedSupplierTotalDue} step="0.01" required value={supplierPaymentAmount} onChange={event => setSupplierPaymentAmount(event.target.value)} placeholder="Enter amount" />
              </label>
              <label style={{ fontSize: '0.78rem', fontWeight: 600 }}>Payment mode *
                <select className="input-field" value={supplierPaymentMode} onChange={event => setSupplierPaymentMode(event.target.value)}>
                  <option>Cash</option><option>UPI</option><option>Bank Transfer</option><option>Cheque</option><option>Other</option>
                </select>
              </label>
              {supplierPaymentMode === 'UPI' && <label style={{ gridColumn: '1 / -1', fontSize: '0.78rem', fontWeight: 600 }}>UTR / transaction reference *
                <input className="input-field" required value={supplierPaymentReference} onChange={event => setSupplierPaymentReference(event.target.value)} placeholder="Enter UTR" />
              </label>}
              {supplierPaymentMode === 'Bank Transfer' && <label style={{ gridColumn: '1 / -1', fontSize: '0.78rem', fontWeight: 600 }}>Bank reference
                <input className="input-field" value={supplierPaymentReference} onChange={event => setSupplierPaymentReference(event.target.value)} placeholder="Enter transaction reference" />
              </label>}
              <label style={{ gridColumn: '1 / -1', fontSize: '0.78rem', fontWeight: 600 }}>Note
                <input className="input-field" value={supplierPaymentNote} onChange={event => setSupplierPaymentNote(event.target.value)} placeholder="Optional payment note" />
              </label>
            </div>
            <div style={{ marginTop: 10, padding: 10, borderRadius: 8, background: 'var(--surface-secondary, #f5f7f6)', color: 'var(--text-secondary)', fontSize: '0.78rem' }}>
              Payable now: <strong>₹{selectedSupplierTotalDue.toLocaleString('en-IN')}</strong>. Payment applies to the oldest unpaid supplier bills first, then Other Khata entries and any older unassigned balance.
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
              <button type="button" className="btn-outline" onClick={() => setShowSupplierPaymentModal(false)}>Cancel</button>
              <button type="submit" className="btn-primary">Save payment</button>
            </div>
          </form>
        </div>
      )}

      {/* Add Expense Modal */}
      {showExpenseModal && (
        <div className="drawer-overlay" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem' }}>
          <form onSubmit={handleAddExpense} className="illoca-card animate-fade-in" style={{ maxWidth: '440px', width: '100%', padding: '1.5rem', background: 'var(--surface-primary)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.25rem', borderBottom: '1px solid var(--border-color)', paddingBottom: '0.75rem' }}>
              <h3 style={{ fontSize: '1.2rem' }}>Record Shop Expense</h3>
              <button type="button" onClick={() => setShowExpenseModal(false)} className="btn-outline" style={{ padding: '0.2rem 0.5rem' }}>✕</button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem', marginBottom: '1.25rem' }}>
              <div>
                <label style={{ fontSize: '0.75rem', fontWeight: 600, display: 'block', marginBottom: '0.25rem' }}>Expense Category *</label>
                <select 
                  value={expCategory} 
                  onChange={(e) => setExpCategory(e.target.value)}
                  className="input-field"
                >
                  {expenseCategories.map(c => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>

              {expenseNeedsPayeeName && <div>
                <label style={{ fontSize: '0.75rem', fontWeight: 600, display: 'block', marginBottom: '0.25rem' }}>
                  {expCategory === 'Staff Salary' ? 'Staff Name *' : 'Paid To / Person Name *'}
                </label>
                <input
                  type="text"
                  placeholder={expCategory === 'Staff Salary' ? 'Enter staff member name' : 'Enter person or business name'}
                  value={expPayeeName}
                  onChange={(e) => setExpPayeeName(e.target.value)}
                  required
                  className="input-field"
                />
              </div>}

              <div>
                <label style={{ fontSize: '0.75rem', fontWeight: 600, display: 'block', marginBottom: '0.25rem' }}>Amount (₹) *</label>
                <input
                  type="number"
                  placeholder="e.g. 1500"
                  value={expAmount}
                  onChange={(e) => setExpAmount(e.target.value)}
                  required
                  className="input-field"
                  style={{ fontSize: '1.1rem', fontWeight: 700, color: 'var(--status-red)' }}
                  autoFocus
                />
              </div>

              <div>
                <label style={{ fontSize: '0.75rem', fontWeight: 600, display: 'block', marginBottom: '0.25rem' }}>Paid Via</label>
                <select 
                  value={expPaidBy} 
                  onChange={(e) => setExpPaidBy(e.target.value)}
                  className="input-field"
                >
                  <option value="Cash">Cash Drawer</option>
                  <option value="UPI">Shop UPI (GPay/PhonePe)</option>
                  <option value="Bank Transfer">Bank Transfer (HDFC)</option>
                </select>
              </div>

              <div>
                <label style={{ fontSize: '0.75rem', fontWeight: 600, display: 'block', marginBottom: '0.25rem' }}>Notes / Description</label>
                <input
                  type="text"
                  placeholder="e.g. Tea for customers or TSSPDCL bill"
                  value={expNotes}
                  onChange={(e) => setExpNotes(e.target.value)}
                  className="input-field"
                />
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem' }}>
              <button type="button" onClick={() => setShowExpenseModal(false)} className="btn-outline">Cancel</button>
              <button type="submit" className="btn-primary" style={{ padding: '0.65rem 1.4rem' }}>
                Save Expense
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Stock Inward Modal */}
      {showInwardModal && (
        <div className="drawer-overlay" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem' }}>
          <form onSubmit={handleStockInward} className="illoca-card animate-fade-in supplier-inward-dialog" style={{ width: 'min(1800px, calc(100vw - 0.5rem))', maxWidth: 'min(1800px, calc(100vw - 0.5rem))', flex: '0 0 min(1800px, calc(100vw - 0.5rem))', boxSizing: 'border-box', maxHeight: '92vh', overflowY: 'auto', padding: '1.5rem', background: 'var(--surface-primary)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.25rem', borderBottom: '1px solid var(--border-color)', paddingBottom: '0.75rem' }}>
              <h3 style={{ fontSize: '1.2rem' }}>{editingBillId ? 'Edit Supplier Bill & Stock Inward' : 'Purchase Stock Inward (From Supplier)'}</h3>
              <button type="button" onClick={() => { setShowInwardModal(false); setEditingBillId(''); }} className="btn-outline" style={{ padding: '0.2rem 0.5rem' }}>✕</button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem', marginBottom: '1.25rem' }}>
              <div>
                <label style={{ fontSize: '0.75rem', fontWeight: 600, display: 'block', marginBottom: '0.25rem' }}>Select Supplier</label>
                <select 
                  value={selectedSupplierId} 
                  onChange={(e) => setSelectedSupplierId(e.target.value)}
                  required
                  disabled={Boolean(editingBillId)}
                  className="input-field"
                >
                  <option value="">-- Choose Supplier --</option>
                  {suppliers.map(s => <option key={s.id} value={s.id}>{s.name} ({s.city})</option>)}
                </select>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
                <div>
                  <label style={{ fontSize: '0.75rem', fontWeight: 600, display: 'block', marginBottom: '0.25rem' }}>Supplier Bill / Invoice No.</label>
                  <input type="text" value={inwardInvoiceNumber} onChange={e => setInwardInvoiceNumber(e.target.value)} placeholder="e.g. INV-1042" className="input-field" />
                </div>
                <div>
                  <label style={{ fontSize: '0.75rem', fontWeight: 600, display: 'block', marginBottom: '0.25rem' }}>Received Date *</label>
                  <input type="date" value={inwardDate} onChange={e => setInwardDate(e.target.value)} required className="input-field" />
                </div>
              </div>

              <div className="illoca-card" onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); handleBillFile(event.dataTransfer.files?.[0]); }} style={{ padding: '0.85rem', border: '1px dashed var(--border-color)', background: 'var(--bg-main)' }}>
                <label style={{ fontSize: '0.75rem', fontWeight: 700, display: 'block', marginBottom: '0.35rem' }}>Supplier bill file (PDF, Excel, or CSV)</label>
                <input type="file" accept=".pdf,.xlsx,.xls,.csv,application/pdf" onChange={event => handleBillFile(event.target.files?.[0])} className="input-field" />
                <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)', marginTop: '0.3rem' }}>
                  {isImportingBill ? (inwardImportStatus || 'Reading bill…') : inwardDocument ? `${inwardDocument.name}${/\.(xlsx|xls|csv)$/i.test(inwardDocument.name) ? ' · spreadsheet rows loaded' : /\.pdf$/i.test(inwardDocument.name) && inwardItems.some(line => line.importedName) ? ` · ${inwardItems.filter(line => line.importedName).length} PDF product rows loaded` : ' · attached'}${inwardGstHint ? ` · GST ${inwardGstHint.includesGst ? 'included' : 'extra'} detected; verify each line` : /\.pdf$/i.test(inwardDocument.name) ? ' · confirm GST status for every line' : ''}` : 'Drop a bill here. Excel/CSV files and selectable or scanned PDFs can prefill product lines for admin review.'}
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
                <label style={{ fontSize: '0.78rem', fontWeight: 700 }}>Products on this bill</label>
                <button type="button" className="btn-outline" onClick={() => setInwardItems(previous => [...previous, newInwardLine()])} style={{ padding: '0.35rem 0.6rem', fontSize: '0.76rem' }}><Plus size={13} /> Add product</button>
              </div>
              <div style={{ marginTop: -8, fontSize: '0.7rem', color: 'var(--text-secondary)' }}>Choose an inventory item or create a new unpublished product. Add IMEIs or serial numbers when the invoice includes them; otherwise leave them blank and add them later from inventory.</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem', maxHeight: '32vh', overflowY: 'auto' }}>
                {inwardItems.map((line, index) => (
                  <div key={line.id} className="illoca-card supplier-inward-line" style={{ padding: '0.7rem', display: 'grid', gridTemplateColumns: 'minmax(280px, 2fr) minmax(90px, 0.6fr) minmax(180px, 1.1fr) minmax(160px, 0.9fr) auto', gap: '0.5rem', alignItems: 'end' }}>
                    <div style={{ position: 'relative', minWidth: 0 }}>
                      <label style={{ fontSize: '0.7rem', fontWeight: 600 }}>Search inventory product {index + 1} *</label>
                      {(() => {
                        const selectedProduct = inventory.find(product => String(product.id) === String(line.productId));
                        const query = supplierProductSearch[line.id] ?? '';
                        const searchText = query.trim().toLowerCase();
                        const matchingProducts = inventory.filter(product => {
                          if (!searchText) return false;
                          return [product.name, product.brand, product.model, product.category, product.hsnCode]
                            .filter(Boolean).some(value => String(value).toLowerCase().includes(searchText));
                        }).slice(0, 12);
                        const getSupplierPurchase = product => [...(product.supplierPurchases || [])]
                          .filter(purchase => !selectedSupplierId || String(purchase.supplierId) === String(selectedSupplierId))
                          .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || String(b.recordedAt || b.billId || '').localeCompare(String(a.recordedAt || a.billId || '')))[0];
                        const selectProduct = product => {
                          const invoiceHint = line.unitCostIncludesGst !== null && line.unitCostIncludesGst !== undefined
                            ? line.unitCostIncludesGst
                            : inwardGstHint?.includesGst;
                          updateInwardLine(line.id, {
                            productId: String(product.id),
                            isNewProduct: false,
                            sellPrice: line.sellPrice || String(product.sellPrice || ''),
                            sellPriceIncludesGst: line.sellPriceIncludesGst ?? product.sellPriceIncludesGst ?? true,
                            unitCostIncludesGst: invoiceHint ?? (product.buyPriceIncludesGst === undefined || product.buyPriceIncludesGst === null ? null : product.buyPriceIncludesGst !== false),
                            gstInclusionSource: invoiceHint !== null && invoiceHint !== undefined
                              ? (line.gstInclusionSource || inwardGstHint?.source || 'uploaded bill')
                              : product.buyPriceIncludesGst === undefined || product.buyPriceIncludesGst === null ? 'bill confirmation required' : 'product setting'
                          });
                          setSupplierProductSearch(previous => { const next = { ...previous }; delete next[line.id]; return next; });
                        };
                        return <>
                          <input
                            className="input-field"
                            value={supplierProductSearch[line.id] ?? (selectedProduct && !line.isNewProduct ? `${selectedProduct.brand || ''} ${selectedProduct.name || ''}`.trim() : '')}
                            onChange={event => {
                              setSupplierProductSearch(previous => ({ ...previous, [line.id]: event.target.value }));
                              if (!event.target.value) updateInwardLine(line.id, { productId: '', isNewProduct: false });
                            }}
                            onFocus={() => {
                              if (selectedProduct && !line.isNewProduct && !supplierProductSearch[line.id]) {
                                setSupplierProductSearch(previous => ({ ...previous, [line.id]: '' }));
                              }
                            }}
                            placeholder={line.importedName ? `Search to match: ${line.importedName}` : 'Type product name, brand, model or category'}
                            required={!line.isNewProduct && !line.productId}
                            aria-label={`Search inventory product ${index + 1}`}
                          />
                          {searchText && !line.isNewProduct && <div style={{ position: 'absolute', zIndex: 30, top: '100%', left: 0, right: 0, maxHeight: 260, overflowY: 'auto', background: 'var(--card-bg, #fff)', border: '1px solid var(--border-color)', borderRadius: 8, boxShadow: '0 8px 24px rgba(0,0,0,.16)' }}>
                            {matchingProducts.length ? matchingProducts.map(product => {
                              const purchase = getSupplierPurchase(product);
                              const purchaseSupplier = purchase?.supplierName || suppliers.find(supplier => String(supplier.id) === String(purchase?.supplierId))?.name;
                              return <button key={product.id} type="button" onClick={() => selectProduct(product)} style={{ width: '100%', textAlign: 'left', padding: '0.55rem 0.65rem', background: 'transparent', border: 0, borderBottom: '1px solid var(--border-color)', cursor: 'pointer', color: 'var(--text-primary)' }}>
                                <span style={{ display: 'block', fontWeight: 700 }}>{product.brand ? `${product.brand} · ` : ''}{product.name}</span>
                                <span style={{ display: 'block', fontSize: '0.68rem', color: 'var(--text-secondary)', marginTop: 2 }}>
                                  Stock {product.stock ?? 0}{purchaseSupplier ? ` · From ${purchaseSupplier} · Last rate ₹${Number(purchase?.unitCost || 0).toLocaleString('en-IN')}` : ' · No purchase history for this supplier'}
                                </span>
                              </button>;
                            }) : <div style={{ padding: '0.65rem', fontSize: '0.75rem', color: 'var(--text-secondary)' }}>No matching inventory product. You can add this as a new product below.</div>}
                          </div>}
                        </>;
                      })()}
                      {line.productId && !line.isNewProduct && <button type="button" className="btn-outline" onClick={() => { updateInwardLine(line.id, { productId: '', isNewProduct: false }); setSupplierProductSearch(previous => { const next = { ...previous }; delete next[line.id]; return next; }); }} style={{ marginTop: 4, padding: '0.25rem 0.45rem', fontSize: '0.68rem' }}>Clear selection</button>}
                      <button type="button" className="btn-outline" onClick={() => {
                        updateInwardLine(line.id, { productId: `NEW-${line.id}`, isNewProduct: true, sellPriceIncludesGst: true });
                        setSupplierProductSearch(previous => ({ ...previous, [line.id]: '' }));
                      }} style={{ marginTop: 4, padding: '0.25rem 0.45rem', fontSize: '0.68rem' }}>＋ Add a new product</button>
                      {line.importedName && <div style={{ fontSize: '0.64rem', color: 'var(--text-secondary)', marginTop: 3 }}>From invoice: {line.importedName}{line.importedHsn ? ` · HSN ${line.importedHsn}` : ''}</div>}
                      {line.isNewProduct && <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2,minmax(0,1fr))', gap: 6, marginTop: 6 }}>
                        <input className="input-field" value={line.newProductName} onChange={event => updateInwardLine(line.id, { newProductName: event.target.value })} placeholder="Product name *" required aria-label={`New product ${index + 1} name`} />
                        <input className="input-field" value={line.newProductCategory} onChange={event => updateInwardLine(line.id, { newProductCategory: event.target.value })} placeholder="Category * (e.g. Accessories)" required aria-label={`New product ${index + 1} category`} />
                        <input className="input-field" value={line.newProductBrand} onChange={event => updateInwardLine(line.id, { newProductBrand: event.target.value })} placeholder="Brand (optional)" aria-label={`New product ${index + 1} brand`} />
                        <input className="input-field" type="text" inputMode="numeric" maxLength={8} value={line.newProductHsn || ''} onChange={event => updateInwardLine(line.id, { newProductHsn: event.target.value.replace(/\D/g, '').slice(0, 8) })} placeholder="HSN code (optional)" aria-label={`New product ${index + 1} HSN code`} />
                        <select className="input-field" value={line.newProductGstRate} onChange={event => updateInwardLine(line.id, { newProductGstRate: event.target.value })} aria-label={`New product ${index + 1} GST rate`} required><option value="">Choose GST rate *</option><option value="0">Non-GST</option><option value="5">5% GST</option><option value="12">12% GST</option><option value="18">18% GST</option><option value="28">28% GST</option></select>
                        <textarea className="input-field" value={isImeiTrackedCategory(line.newProductCategory) ? (line.imei1Values.length ? line.imei1Values : line.identifiers).join('\n') : (line.identifiers.length ? line.identifiers : line.imei1Values).join('\n')} onChange={event => {
                          const values = parseSupplierIdentifierList(event.target.value);
                          updateInwardLine(line.id, isImeiTrackedCategory(line.newProductCategory) ? { imei1Values: values, identifiers: [] } : { identifiers: values, imei1Values: [] });
                        }} placeholder={isImeiTrackedCategory(line.newProductCategory) ? 'IMEI 1 per unit, one per line (optional)' : 'Serial numbers, one per line (optional)'} aria-label={`New product ${index + 1} identifiers`} rows={2} style={{ gridColumn: '1 / -1' }} />
                      </div>}
                      {line.productId && !line.isNewProduct && (() => {
                        const product = inventory.find(item => String(item.id) === String(line.productId));
                        const mobile = isImeiTrackedCategory(product?.category);
                        return <div style={{ marginTop: 7 }}>
                          <label style={{ fontSize: '0.68rem', fontWeight: 600, display: 'block' }}>{mobile ? 'IMEI 1 per unit (optional)' : 'Serial number per unit (optional)'}</label>
                          <textarea className="input-field" value={mobile ? line.imei1Values.join('\n') : line.identifiers.join('\n')} onChange={event => {
                            const values = parseSupplierIdentifierList(event.target.value);
                            updateInwardLine(line.id, mobile ? { imei1Values: values } : { identifiers: values });
                          }} placeholder={mobile ? `Up to ${Number(line.quantity) || 1} IMEIs; leave blank if not listed on bill` : `Up to ${Number(line.quantity) || 1} serial numbers; optional`} aria-label={`${mobile ? 'IMEI' : 'Serial number'} identifiers for product ${index + 1}`} rows={2} />
                          {mobile && <>
                            <label style={{ fontSize: '0.68rem', fontWeight: 600, display: 'block', marginTop: 5 }}>IMEI 2 per unit (if present)</label>
                            <textarea className="input-field" value={line.imei2Values.join('\n')} onChange={event => updateInwardLine(line.id, { imei2Values: parseSupplierIdentifierList(event.target.value) })} placeholder="Optional second IMEI for dual-SIM phones" aria-label={`Second IMEI identifiers for product ${index + 1}`} rows={2} />
                          </>}
                        </div>;
                      })()}
                    </div>
                    <div>
                      <label style={{ fontSize: '0.7rem', fontWeight: 600 }}>Qty *</label>
                      <input type="number" min="1" step="1" value={line.quantity} onChange={event => updateInwardLine(line.id, { quantity: event.target.value })} required className="input-field" />
                    </div>
                    <div>
                      <label style={{ fontSize: '0.7rem', fontWeight: 600 }}>Supplier unit cost ₹ *</label>
                      <input type="number" min="0.01" step="0.01" value={line.unitCost} onChange={event => updateInwardLine(line.id, { unitCost: event.target.value })} required className="input-field" />
                      {(() => {
                        const storedProduct = line.isNewProduct
                          ? { gstRate: Number(line.newProductGstRate) || 0, isGst: Number(line.newProductGstRate) > 0 }
                          : inventory.find(item => String(item.id) === String(line.productId));
                        const product = storedProduct && line.billGstRate !== null && line.billGstRate !== undefined && line.billGstRate !== ''
                          ? { ...storedProduct, gstRate: Number(line.billGstRate), isGst: Number(line.billGstRate) > 0 }
                          : storedProduct;
                        const rate = productGstRate(product);
                        const cost = getPurchaseCostBreakdown(line.unitCost, rate, line.unitCostIncludesGst);
                        return <>
                          {rate > 0 ? <>
                            {!line.isNewProduct && <>
                              <label style={{ display: 'block', marginTop: 5, fontSize: '0.66rem', color: 'var(--text-secondary)' }}>Product GST rate</label>
                              <select value={line.billGstRate ?? product?.gstRate ?? 0} onChange={event => updateInwardLine(line.id, { billGstRate: Number(event.target.value) })} className="input-field" aria-label={`Product GST rate for product ${index + 1}`}>
                                {[...new Set([0, 5, 12, 18, 28, Number(product?.gstRate || 0), ...(line.billGstRate == null ? [] : [Number(line.billGstRate)])])].sort((a, b) => a - b).map(rateOption => <option key={rateOption} value={rateOption}>{rateOption === 0 ? '0% Non-GST' : `${rateOption}% GST`}</option>)}
                              </select>
                              {line.billGstRate != null && <small style={{ color: 'var(--text-muted)' }}>Rate read from supplier bill; verify before saving.</small>}
                            </>}
                            <label style={{ display: 'block', marginTop: 5, fontSize: '0.66rem', color: 'var(--text-secondary)' }}>GST in this bill price? ({rate}%)</label>
                            <select value={line.unitCostIncludesGst === true ? 'included' : line.unitCostIncludesGst === false ? 'extra' : ''} onChange={event => updateInwardLine(line.id, { unitCostIncludesGst: event.target.value === 'included' ? true : event.target.value === 'extra' ? false : null, gstInclusionSource: 'admin' })} className="input-field" aria-label={`GST inclusion for product ${index + 1}`}>
                              <option value="">Choose GST status</option>
                              <option value="included">Included in unit cost</option>
                              <option value="extra">Add GST to unit cost</option>
                            </select>
                            <div style={{ fontSize: '0.62rem', color: 'var(--text-muted)', marginTop: 3 }}>{line.gstInclusionSource === 'uploaded spreadsheet' || line.gstInclusionSource === 'uploaded PDF' || line.gstInclusionSource === 'uploaded bill' ? `Suggested from ${line.gstInclusionSource}; verify against invoice.` : line.gstInclusionSource === 'product setting' ? 'Prefilled from this product’s last purchase; change to match this invoice.' : 'Choose according to the supplier invoice.'}</div>
                            {Number(line.unitCost) > 0 && <div style={{ fontSize: '0.66rem', color: 'var(--text-secondary)', marginTop: 3 }}>Cost before GST ₹{cost.taxable.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} + supplier GST ₹{cost.gst.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} = inventory cost / unit ₹{cost.gross.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} · Qty total ₹{(cost.gross * (Number(line.quantity) || 0)).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>}
                          </> : <div style={{ fontSize: '0.62rem', color: 'var(--text-muted)', marginTop: 4 }}>No GST applies to this product.</div>}
                        </>;
                      })()}
                    </div>
                    <div>
                      <label style={{ fontSize: '0.7rem', fontWeight: 600 }}>Selling price ₹</label>
                      <input type="number" min="0.01" step="0.01" required value={line.sellPrice || (!line.isNewProduct ? inventory.find(product => String(product.id) === String(line.productId))?.sellPrice || '' : '')} onChange={event => updateInwardLine(line.id, { sellPrice: event.target.value })} placeholder="e.g. 150" className="input-field" aria-label={`Selling price for product ${index + 1}`} />
                      <label style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 4, fontSize: '0.62rem', color: 'var(--text-secondary)' }}>
                        <input type="checkbox" checked={line.sellPriceIncludesGst !== false} onChange={event => updateInwardLine(line.id, { sellPriceIncludesGst: event.target.checked })} />
                        Selling price already includes GST
                      </label>
                      <div style={{ fontSize: '0.62rem', color: 'var(--text-muted)', marginTop: 3 }}>{line.sellPriceIncludesGst ? 'GST is split out of this price.' : 'Customer bill adds this product’s GST rate to this price.'}</div>
                      {(() => {
                        const product = line.isNewProduct
                          ? { gstRate: Number(line.newProductGstRate) || 0, isGst: Number(line.newProductGstRate) > 0 }
                          : inventory.find(item => String(item.id) === String(line.productId));
                        const price = Number(line.sellPrice || product?.sellPrice || 0);
                        if (!price) return null;
                        const rate = productGstRate(product);
                        const breakdown = getSalePriceBreakdown(price, 1, rate, line.sellPriceIncludesGst !== false, rate > 0);
                        return <div style={{ fontSize: '0.66rem', color: 'var(--text-secondary)', marginTop: 3 }}>
                          Taxable selling price ₹{breakdown.taxable.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} + GST ₹{breakdown.gst.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} = customer price / unit ₹{breakdown.gross.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </div>;
                      })()}
                    </div>
                    <button type="button" className="btn-outline" title="Remove product" disabled={inwardItems.length === 1} onClick={() => setInwardItems(previous => previous.filter(item => item.id !== line.id))} style={{ color: 'var(--status-red)', padding: '0.45rem' }}><Trash2 size={14} /></button>
                    {(line.identifiers?.length > 0 || line.imei1Values?.length > 0 || line.imei2Values?.length > 0) && <div style={{ gridColumn: '1 / -1', fontSize: '0.7rem', color: 'var(--text-secondary)' }}>{line.identifiers.length + line.imei1Values.length + line.imei2Values.length} identifier(s) imported from bill; identifiers can also be added from inventory edit.</div>}
                  </div>
                ))}
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem' }}>
              <button type="button" onClick={() => { setShowInwardModal(false); setEditingBillId(''); }} className="btn-outline">Cancel</button>
              <button type="submit" className="btn-primary" style={{ padding: '0.65rem 1.4rem' }}>
                {editingBillId ? 'Save Bill Changes' : 'Inward to Stock'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Add Supplier Modal */}
      {showSupplierModal && (
        <div className="drawer-overlay" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem' }}>
          <form onSubmit={handleAddSupplier} className="illoca-card animate-fade-in" style={{ maxWidth: '440px', width: '100%', padding: '1.5rem', background: 'var(--surface-primary)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.25rem', borderBottom: '1px solid var(--border-color)', paddingBottom: '0.75rem' }}>
              <h3 style={{ fontSize: '1.2rem' }}>{editingSupplierId ? 'Edit Supplier' : 'Add New Supplier'}</h3>
              <button type="button" onClick={() => { setShowSupplierModal(false); setEditingSupplierId(''); }} className="btn-outline" style={{ padding: '0.2rem 0.5rem' }}>✕</button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem', marginBottom: '1.25rem' }}>
              <div>
                <label style={{ fontSize: '0.75rem', fontWeight: 600, display: 'block', marginBottom: '0.25rem' }}>Supplier Business Name *</label>
                <input
                  type="text"
                  placeholder="e.g. Hyderabad Mobile Hub"
                  value={suppName}
                  onChange={(e) => setSuppName(e.target.value)}
                  required
                  className="input-field"
                />
              </div>

              <div>
                <label style={{ fontSize: '0.75rem', fontWeight: 600, display: 'block', marginBottom: '0.25rem' }}>Contact Person Name</label>
                <input
                  type="text"
                  placeholder="Manager / Sales Rep"
                  value={suppContact}
                  onChange={(e) => setSuppContact(e.target.value)}
                  className="input-field"
                />
              </div>

              <div>
                <label style={{ fontSize: '0.75rem', fontWeight: 600, display: 'block', marginBottom: '0.25rem' }}>Phone Number *</label>
                <input
                  type="text"
                  placeholder="10-digit Phone"
                  value={suppPhone}
                  onChange={(e) => setSuppPhone(e.target.value)}
                  required
                  className="input-field"
                />
              </div>

              <div>
                <label style={{ fontSize: '0.75rem', fontWeight: 600, display: 'block', marginBottom: '0.25rem' }}>City / Location</label>
                <input
                  type="text"
                  placeholder="Hyderabad / Nizamabad"
                  value={suppCity}
                  onChange={(e) => setSuppCity(e.target.value)}
                  className="input-field"
                />
              </div>

              <div>
                <label style={{ fontSize: '0.75rem', fontWeight: 600, display: 'block', marginBottom: '0.25rem' }}>GSTIN</label>
                <input
                  type="text"
                  placeholder="GST Number"
                  value={suppGstin}
                  onChange={(e) => setSuppGstin(e.target.value.toUpperCase())}
                  className="input-field"
                />
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem' }}>
              <button type="button" onClick={() => { setShowSupplierModal(false); setEditingSupplierId(''); }} className="btn-outline">Cancel</button>
              <button type="submit" className="btn-primary" style={{ padding: '0.65rem 1.4rem' }}>
                {editingSupplierId ? 'Save Changes' : 'Save Supplier'}
              </button>
            </div>
          </form>
        </div>
      )}

    </div>
  );
}

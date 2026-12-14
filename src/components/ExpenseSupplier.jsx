import { getLocalDateString } from '../utils/dateUtils';
import React, { useEffect, useMemo, useRef, useState } from 'react';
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
import { getAvailableCategories, isImeiTrackedCategory, saveCustomCategory } from '../utils/customTaxonomy';
import { getSupplierBillDocument, saveSupplierBillDocument } from '../utils/supplierBillStore';
import { getPurchaseCostBreakdown, getSalePriceBreakdown } from '../utils/gstPricing';
import { countUniqueSupplierBills, getNetSupplierAllocations } from '../utils/supplierAccounting';
import { applySupplierPayment } from '../utils/supplierPayments';
import { applySupplierBillInventoryUpdate, getSupplierBillBalancePayable, getSupplierBillFinancialFields } from '../utils/supplierBillMode';
import { normalizeSupplierInvoiceNumber } from '../utils/supplierInvoiceNumber';
import { findMatchingInventoryVariant } from '../utils/inventoryVariantMatch';
import { findSupplierIntakeMatch } from '../utils/supplierIntakeMatching';
import { parseSupplierOcrInvoiceTable, parseSupplierPdfPages, supplierPdfOcrResultToItems } from '../utils/supplierPdfParser';
import { getSupplierLineIdentifiers, normalizeSupplierLineIdentifiers, parseSupplierIdentifierList, validateSupplierLineIdentifiers } from '../utils/supplierIdentifiers';
import { findDuplicateSupplier, normalizeSupplierName, normalizeSupplierPhone, validateSupplierDetails } from '../utils/supplierIdentity';
import { autoMapHistoricalSupplierBillLines, findHistoricalBillProductMatch, mapHistoricalSupplierBillLines, recoverUnlinkedHistoricalSupplierLines, suggestHistoricalBillProductMappings } from '../utils/supplierHistoryMapping';
import { compressImageFile, saveProductImage } from '../utils/productImageStore';
import { buildProductScanUrl } from '../utils/productTerms';

const newInwardLine = () => ({ id: `LINE-${Date.now()}-${Math.random()}`, productId: '', quantity: '1', unitCost: '', unitCostIncludesGst: null, sellPrice: '', sellPriceIncludesGst: true, billGstRate: null, isNewProduct: false, forceNewProduct: false, newProductName: '', newProductCategory: '', newProductCategoryCustom: '', newProductBrand: '', newProductHsn: '', newProductMrp: '', newProductGstRate: '', newProductImage: '', newProductImageError: '', newProductRack: 'R-01', newProductBin: 'B-01', identifiers: [], imei1Values: [], imei2Values: [] });

const normalizeSupplierProductName = value => String(value || '')
  .toLowerCase()
  .replace(/\bswm\b/g, 'samsung washing machine')
  .replace(/\bt\/c\b|\btype\s*-?\s*c\b/g, 'typec')
  .replace(/[^a-z0-9]+/g, ' ')
  .trim()
  .replace(/\s+/g, ' ');

const findSupplierAliasMatch = (inventory, supplierId, sourceName) => {
  const source = normalizeSupplierProductName(sourceName);
  if (!source || !supplierId) return null;
  const matches = inventory.filter(product => (product.supplierPurchases || []).some(purchase =>
    String(purchase.supplierId) === String(supplierId)
    && normalizeSupplierProductName(purchase.supplierProductName) === source
  ));
  return matches.length === 1 ? matches[0] : null;
};
const getSupplierDraftCategory = line => line?.newProductCategory === '__add_custom__'
  ? String(line?.newProductCategoryCustom || '').trim()
  : String(line?.newProductCategory || '').trim();
const productGstRate = product => Math.max(0, Number(product?.gstRate ?? (product?.isGst ? 18 : 0)) || 0);
const isSupplierPaymentUnverified = bill => bill?.paymentStatus === 'UNVERIFIED';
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
const inferSupplierProductCategory = (name, inventory = []) => {
  const value = String(name || '').toLowerCase();
  const knownCategories = [...new Set((inventory || []).map(product => String(product.category || '').trim()).filter(Boolean))];
  const matchingCategory = pattern => knownCategories.find(category => pattern.test(category));
  if (/\b(tv|television|led|oled)\b/.test(value)) return matchingCategory(/television|tv/i) || 'Televisions';
  if (/\b(washing machine|refrigerator|fridge|air conditioner|\bac\b|microwave|cooler)\b/.test(value)) return matchingCategory(/appliance|home/i) || 'Home Appliances';
  if (/\b(iphone|smartphone|mobile|oneplus|redmi|xiaomi|vivo|oppo|realme|samsung|motorola|pixel)\b/.test(value)) return matchingCategory(/mobile|smartphone/i) || 'Smartphones & 5G';
  if (/\b(charger|cable|earbud|earphone|headphone|power bank|adapter)\b/.test(value)) return matchingCategory(/accessor/i) || 'Accessories';
  return matchingCategory(/accessor/i) || 'General';
};
const SupplierIdentifierSlots = ({ line, index, category, updateInwardLine }) => {
  const count = Math.max(1, Number.parseInt(line.quantity, 10) || 1);
  const mobile = isImeiTrackedCategory(category);
  const groups = mobile
    ? [{ key: 'imei1Values', label: 'IMEI 1' }, { key: 'imei2Values', label: 'IMEI 2 (if present)' }]
    : [{ key: 'identifiers', label: 'Serial number' }];
  return <div style={{ gridColumn: '1 / -1', display: 'grid', gridTemplateColumns: `repeat(auto-fit, minmax(min(100%, 205px), 1fr))`, gap: 8, marginTop: 5 }}>
    {groups.map(group => <fieldset key={group.key} style={{ minWidth: 0, margin: 0, padding: '0.45rem 0.55rem 0.55rem', border: '1px solid var(--border-color)', borderRadius: 8 }}>
      <legend style={{ padding: '0 0.2rem', fontSize: '0.68rem', fontWeight: 700 }}>{group.label} · {count} {count === 1 ? 'unit' : 'units'}</legend>
      <div style={{ display: 'grid', gap: 5 }}>
        {Array.from({ length: count }, (_, slot) => <input key={slot} className="input-field" value={(line[group.key] || [])[slot] || ''} onChange={event => {
          const values = [...(line[group.key] || [])];
          values[slot] = event.target.value;
          updateInwardLine(line.id, { [group.key]: values });
        }} placeholder={`${group.label} for unit ${slot + 1}`} aria-label={`${group.label} for product ${index + 1}, unit ${slot + 1}`} />)}
      </div>
    </fieldset>)}
  </div>;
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
    // Preserve the invoice's table columns and numbered row boundaries. PSM 6
    // flattened this scan's separate columns into one description and treated
    // GST and line amounts as extra products.
    await worker.setParameters({ tessedit_pageseg_mode: '4' });
    const pages = [];
    for (let index = 1; index <= pdf.numPages; index++) {
      onProgress(`Scanning bill page ${index} of ${pdf.numPages}…`);
      const page = await pdf.getPage(index);
      // Supplier invoices often contain dense tables and narrow quantity/GST
      // columns. Render at print-like resolution so OCR can distinguish them.
      const scale = 3;
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) throw new Error('Could not prepare a page for OCR on this device.');
      await page.render({ canvasContext: context, viewport }).promise;
      const { data } = await worker.recognize(canvas, {}, { text: true, blocks: true });
      const items = supplierPdfOcrResultToItems(data, viewport, scale);
      // Read the narrow Qty column separately with a numeric whitelist. This
      // reliably recovers digits that whole-page OCR mistakes for letters.
      const cropLeft = Math.round(viewport.width * 0.529);
      const cropTop = Math.round(viewport.height * 0.205);
      const cropSourceWidth = Math.round(viewport.width * 0.093);
      const cropSourceHeight = Math.min(Math.round(viewport.height * 0.724), canvas.height - cropTop);
      if (cropSourceHeight > 0) {
        const cropScale = 2;
        const quantityCanvas = document.createElement('canvas');
        quantityCanvas.width = cropSourceWidth * cropScale;
        quantityCanvas.height = cropSourceHeight * cropScale;
        quantityCanvas.getContext('2d').drawImage(canvas, cropLeft, cropTop, cropSourceWidth, cropSourceHeight,
          0, 0, quantityCanvas.width, quantityCanvas.height);
        await worker.setParameters({ tessedit_pageseg_mode: '6', tessedit_char_whitelist: '0123456789' });
        const { data: quantityData } = await worker.recognize(quantityCanvas, {}, { text: true, blocks: true });
        const quantityLines = (quantityData.blocks || []).flatMap(block => block.paragraphs || [])
          .flatMap(paragraph => paragraph.lines || []);
        for (const line of quantityLines) {
          const baseline = Number(line.baseline?.y0);
          if (!Number.isFinite(baseline)) continue;
          for (const word of line.words || []) {
            const value = String(word.text || '').trim();
            if (!/^\d{1,3}$/.test(value)) continue;
            const originalX = cropLeft + Number(word.bbox?.x0 || 0) / cropScale;
            const originalY = cropTop + baseline / cropScale;
            items.push({ str: value, transform: [1, 0, 0, 1, originalX / scale, (viewport.height - originalY) / scale], isOcrWord: true });
          }
        }
        quantityCanvas.width = 0;
        quantityCanvas.height = 0;
        await worker.setParameters({ tessedit_pageseg_mode: '4', tessedit_char_whitelist: '' });
      }
      pages.push(items);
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
  setInvoices,
  role 
}) {
  const [activeSubTab, setActiveSubTab] = useState(initialSubTab); // expenses | suppliers

  useEffect(() => {
    if (role !== 'admin' || !inventory.length || !suppliers.length) return;
    const mapped = autoMapHistoricalSupplierBillLines({ inventory, suppliers });
    const recovered = recoverUnlinkedHistoricalSupplierLines({ inventory: mapped.inventory, suppliers: mapped.suppliers, invoices });
    if (!mapped.mappedCount && !recovered.createdCount && !recovered.linkedSalesCount && !recovered.stockAdjustedCount) return;
    setInventory(recovered.inventory);
    setSuppliers(recovered.suppliers);
    if (recovered.linkedSalesCount && typeof setInvoices === 'function') setInvoices(recovered.invoices);
  }, [inventory, suppliers, invoices, role, setInventory, setSuppliers, setInvoices]);
  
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
  const [selectedSupplierBillDetail, setSelectedSupplierBillDetail] = useState(null);
  const [supplierProfileTab, setSupplierProfileTab] = useState('invoices');
  const [suppName, setSuppName] = useState('');
  const [suppContact, setSuppContact] = useState('');
  const [suppPhone, setSuppPhone] = useState('');
  const [suppCity, setSuppCity] = useState('');
  const [suppGstin, setSuppGstin] = useState('');

  // Stock Purchase Inward state
  const [showInwardModal, setShowInwardModal] = useState(false);
  const [isSavingInward, setIsSavingInward] = useState(false);
  const [recordHistoryOnly, setRecordHistoryOnly] = useState(false);
  const stockInwardSubmittingRef = useRef(false);
  const [selectedSupplierId, setSelectedSupplierId] = useState('');
  const [detectedSupplierDraft, setDetectedSupplierDraft] = useState(null);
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
  const [historicalMapping, setHistoricalMapping] = useState(null);
  const [historicalMappingChoices, setHistoricalMappingChoices] = useState({});
  const [historicalMappingSearches, setHistoricalMappingSearches] = useState({});
  const selectedInwardSupplier = suppliers.find(supplier => String(supplier.id) === String(selectedSupplierId))
    || (detectedSupplierDraft && String(detectedSupplierDraft.id) === String(selectedSupplierId) ? detectedSupplierDraft : null);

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
    const supplierDraft = { name: suppName, phone: suppPhone, city: suppCity, gstin: suppGstin };
    const validationError = validateSupplierDetails(supplierDraft);
    if (validationError) {
      alert(validationError);
      return;
    }

    const existingSupplier = findDuplicateSupplier(suppliers, supplierDraft, editingSupplierId);
    if (existingSupplier) {
      alert(`${existingSupplier.name} may already be in the supplier directory. Check the existing supplier before adding another record.`);
      return;
    }

    const supplierData = {
      name: suppName.trim(),
      contactPerson: suppContact.trim(),
      phone: normalizeSupplierPhone(suppPhone),
      city: suppCity.trim(),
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

  const deleteSupplier = supplier => {
    if (role !== 'admin') return;
    const supplierId = String(supplier.id);
    const confirmed = window.confirm(`Delete supplier “${supplier.name}”?\n\nThis permanently removes the supplier record. Choose Cancel to keep it.`);
    if (!confirmed) return;

    const hasInventoryHistory = inventory.some(product =>
      String(product.supplierId || '') === supplierId
      || (product.supplierPurchases || []).some(purchase => String(purchase.supplierId || '') === supplierId)
      || (product.units || []).some(unit => String(unit.supplierId || '') === supplierId)
    );
    const hasSalesHistory = invoices.some(invoice =>
      (invoice.items || []).some(line => (line.supplierAllocations || []).some(allocation => String(allocation.supplierId || '') === supplierId))
      || (invoice.returnTransactions || []).some(entry => (entry.replacementLines || entry.replacements || []).some(line => (line.supplierAllocations || []).some(allocation => String(allocation.supplierId || '') === supplierId)))
    );
    const hasFinancialHistory = (supplier.purchaseBills || []).length > 0
      || (supplier.payments || []).length > 0
      || (supplier.khataEntries || []).length > 0
      || Number(supplier.balancePayable || 0) > 0;

    if (hasInventoryHistory || hasSalesHistory || hasFinancialHistory) {
      alert(`“${supplier.name}” has linked bills, payments, stock, or sales history and cannot be deleted. Keep the supplier record so purchase and profit reports remain accurate.`);
      return;
    }
    setSuppliers(previous => previous.filter(item => String(item.id) !== supplierId));
  };

  const updateInwardLine = (lineId, updates) => setInwardItems(previous => previous.map(line => line.id === lineId ? { ...line, ...updates } : line));

  const editSupplierBill = (supplierId, bill) => {
    if (role !== 'admin') return;
    setRecordHistoryOnly(false);
    const lines = (bill.lines?.length ? bill.lines : [{
      productId: bill.productId, productName: bill.productName, quantity: bill.quantity, unitCost: bill.unitCost,
      identifiers: bill.identifiers || [], imei1Values: bill.imei1Values || [], imei2Values: bill.imei2Values || []
    }]).map(line => {
      const exactProduct = inventory.find(item => String(item.id) === String(line.productId));
      const matchedProduct = exactProduct || findMatchingInventoryVariant(inventory, { name: line.productName }) || findSupplierAliasMatch(inventory, supplierId, line.productName);
      return {
        ...newInwardLine(), productId: String(matchedProduct?.id || (exactProduct ? line.productId : '')),
        isNewProduct: false,
        quantity: String(line.quantity || 1), unitCost: String(line.unitCostEntered ?? line.unitCost ?? ''), unitCostIncludesGst: line.unitCostIncludesGst !== false,
        newProductName: line.productName || '',
        newProductCategory: matchedProduct?.category || inferSupplierProductCategory(line.productName, inventory),
        newProductBrand: matchedProduct?.brand || line.brand || '',
        newProductHsn: line.hsn || '',
        newProductGstRate: line.gstRate == null ? '' : String(line.gstRate),
        billGstRate: line.gstRate ?? null,
        importedHsn: line.hsn || '',
        sellPrice: String(matchedProduct?.sellPrice ?? ''),
        sellPriceIncludesGst: line.sellPriceIncludesGst ?? matchedProduct?.sellPriceIncludesGst ?? true,
        identifiers: [...(line.identifiers || [])], imei1Values: [...(line.imei1Values || [])], imei2Values: [...(line.imei2Values || [])], importedName: line.productName || ''
      };
    });
    setEditingBillId(bill.id);
    setSelectedSupplierId(supplierId);
    setDetectedSupplierDraft(null);
    setInwardInvoiceNumber(bill.invoiceNumber || '');
    setInwardDate(bill.date || getLocalDateString());
    setInwardItems(lines.length ? lines : [newInwardLine()]);
    setInwardDocument(null);
    setInwardGstHint(null);
    setShowInwardModal(true);
  };

  const openHistoricalMapping = (supplierId, bill) => {
    if (role !== 'admin') return;
    const supplier = suppliers.find(item => String(item.id) === String(supplierId));
    if (!supplier) return;
    const suggestions = suggestHistoricalBillProductMappings(bill, inventory);
    setHistoricalMapping({ supplierId: String(supplier.id), billId: String(bill.id), bill, suggestions });
    setHistoricalMappingChoices(Object.fromEntries(suggestions.filter(item => item.suggestedProductId).map(item => [item.lineId, String(item.suggestedProductId)])));
    setHistoricalMappingSearches(Object.fromEntries((bill.lines || []).map(line => [line.lineId, line.productName || ''])));
  };

  const saveHistoricalMapping = () => {
    if (!historicalMapping || role !== 'admin') return;
    try {
      const result = mapHistoricalSupplierBillLines({
        inventory,
        suppliers,
        supplierId: historicalMapping.supplierId,
        billId: historicalMapping.billId,
        productByLineId: historicalMappingChoices
      });
      setInventory(result.inventory);
      setSuppliers(result.suppliers);
      setHistoricalMapping(null);
      setHistoricalMappingChoices({});
      setHistoricalMappingSearches({});
      alert(`Linked ${result.mappedCount} historical bill line(s) to existing inventory. Stock, current buy/sell prices, bill totals, GST, payments, and supplier balances were not changed.`);
    } catch (error) {
      alert(error.message || 'Could not map the supplier bill lines. No changes were saved.');
    }
  };

  const handleBillFile = async file => {
    if (!file) return;
    if (detectedSupplierDraft?.id === selectedSupplierId) setSelectedSupplierId('');
    setDetectedSupplierDraft(null);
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
          const tableLines = parseSupplierOcrInvoiceTable(recognizedPages);
          // Generic OCR fallback can turn addresses, tax columns and dates
          // into stock rows. If the invoice's table cannot be anchored, fail
          // closed and ask the admin to enter/review it instead.
          parsed = { ...parsed, lines: tableLines };
        }
        if (parsed.supplier) {
          const detectedSupplier = parsed.supplier;
          const detectedGstin = String(detectedSupplier.gstin || '').replace(/\s/g, '').toUpperCase();
          const detectedPhone = String(detectedSupplier.phone || '').replace(/\D/g, '').slice(-10);
          const matchingSupplier = suppliers.find(supplier =>
            (detectedGstin && String(supplier.gstin || '').replace(/\s/g, '').toUpperCase() === detectedGstin)
            || (detectedPhone && String(supplier.phone || '').replace(/\D/g, '').slice(-10) === detectedPhone)
            || (detectedSupplier.name && normalizeSupplierName(supplier.name) === normalizeSupplierName(detectedSupplier.name))
          );
          if (matchingSupplier) {
            setSelectedSupplierId(String(matchingSupplier.id));
            setDetectedSupplierDraft(null);
          } else if (detectedSupplier.name || detectedGstin) {
            const draft = {
              id: `DRAFT-SUPP-${Date.now()}`,
              name: detectedSupplier.name || `Supplier ${detectedGstin}`,
              contactPerson: '',
              phone: detectedSupplier.phone || '',
              city: detectedSupplier.city || '',
              gstin: detectedSupplier.gstin || '',
              isInvoiceDetected: true
            };
            setDetectedSupplierDraft(draft);
            setSelectedSupplierId(draft.id);
          }
        }
        const billText = recognizedPages.flat().map(item => item.str || '').join(' ');
        const lineGstHint = parsed.lines.find(line => line.unitCostIncludesGst !== null)?.unitCostIncludesGst;
        const detected = parsed.includesGst ?? lineGstHint ?? inferGstInclusionFromText(billText);
        if (parsed.invoiceNumber) setInwardInvoiceNumber(parsed.invoiceNumber);
        if (parsed.invoiceDate) setInwardDate(parsed.invoiceDate);
        if (parsed.lines.length) {
          const lines = parsed.lines.map(parsedLine => {
            const lineIncludesGst = parsedLine.unitCostIncludesGst ?? detected;
            const product = findSupplierIntakeMatch(inventory, {
              name: parsedLine.name,
              unitCost: parsedLine.unitCost,
              unitCostIncludesGst: lineIncludesGst,
              gstRate: parsedLine.gstRate
            }, selectedSupplierId);
            const importedCategory = product?.category || inferSupplierProductCategory(parsedLine.name, inventory);
            const line = newInwardLine();
            return {
              ...line,
              productId: product?.id || `NEW-${line.id}`,
              isNewProduct: !product,
              forceNewProduct: !product,
              newProductName: product ? '' : parsedLine.name,
              newProductCategory: importedCategory,
              newProductBrand: product?.brand || '',
              newProductHsn: parsedLine.hsn || '',
              newProductGstRate: parsedLine.gstRate == null ? '' : String(parsedLine.gstRate),
              importedName: parsedLine.name,
              importedHsn: parsedLine.hsn,
              quantity: String(parsedLine.quantity),
              unitCost: String(Math.round(parsedLine.unitCost * 100) / 100),
              billGstRate: parsedLine.gstRate,
              billGstAmountPerUnit: parsedLine.gstAmountPerUnit,
              identifiers: mobile ? [] : (parsedLine.identifiers || []),
              imei1Values: [...(parsedLine.imei1Values || []), ...(mobile ? (parsedLine.identifiers || []) : [])],
              imei2Values: parsedLine.imei2Values || [],
              unitCostIncludesGst: lineIncludesGst,
              gstInclusionSource: lineIncludesGst === null ? 'admin review required' : 'uploaded PDF'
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
        const importedGstRate = inferGstRateFromRow(row);
        const unitCost = Number(getCell(row, 'unitcost', 'purchasecost', 'cost', 'rate', 'purchaseprice')) || 0;
        const unitCostIncludesGst = inferGstInclusionFromRow(row);
        const product = findSupplierIntakeMatch(inventory, {
          name: productName,
          unitCost,
          unitCostIncludesGst,
          gstRate: importedGstRate,
          category: getCell(row, 'category'),
          brand: getCell(row, 'brand'),
          model: getCell(row, 'model'),
          ram: getCell(row, 'ram', 'memory'),
          storage: getCell(row, 'storage', 'capacity', 'rom'),
          color: getCell(row, 'color', 'colour')
        }, selectedSupplierId);
        const list = value => String(value || '').split(/[\n,;]+/).map(value => value.trim()).filter(Boolean);
        let imei1Values = list(getCell(row, 'imei1', 'imei'));
        const imei2Values = list(getCell(row, 'imei2'));
        const identifiers = list(getCell(row, 'serialnumbers', 'serialnumber', 'serialno', 'serial'));
        const genericIds = list(getCell(row, 'imeis'));
        const importedCategory = product?.category || inferSupplierProductCategory(productName, inventory);
        if (isImeiTrackedCategory(importedCategory) && !imei1Values.length) imei1Values = genericIds;
        else if (!identifiers.length) identifiers.push(...genericIds);
        const line = newInwardLine();
        return {
          ...line,
          productId: product?.id || (productName ? `NEW-${line.id}` : ''),
          isNewProduct: !product && Boolean(productName),
          forceNewProduct: !product && Boolean(productName),
          newProductName: product ? '' : productName,
          newProductCategory: importedCategory,
          newProductBrand: product?.brand || String(getCell(row, 'brand') || '').trim(),
          newProductHsn: String(getCell(row, 'hsn', 'hsncode') || '').trim(),
          newProductGstRate: importedGstRate == null ? '' : String(importedGstRate),
          quantity: String(Number(getCell(row, 'quantity', 'qty', 'units', 'pcs')) || 1),
          unitCost: String(unitCost || ''),
          unitCostIncludesGst,
          gstInclusionSource: unitCostIncludesGst === null ? 'unknown' : 'uploaded spreadsheet',
          identifiers,
          imei1Values,
          imei2Values,
          importedName: productName,
          billGstRate: importedGstRate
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
    if (stockInwardSubmittingRef.current) return;
    stockInwardSubmittingRef.current = true;
    setIsSavingInward(true);
    try {
    const supplier = selectedInwardSupplier;
    if (!supplier || !inwardItems.length) return;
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
        category: getSupplierDraftCategory(line),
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
        stock: 0, lowStockThreshold: 2, rack: line.newProductRack || 'R-01', bin: line.newProductBin || 'B-01', locations: [],
        units: [], imeis: [], serialNumbers: [], barcodes: [], status: 'Active', isPublished: false,
        supplierId: selectedSupplierId,
        supplierName: supplier.name || ''
      };
      const matchedProduct = line.forceNewProduct ? null : findSupplierIntakeMatch(inventory, {
        ...proposedProduct,
        unitCost,
        unitCostIncludesGst: line.unitCostIncludesGst,
        gstRate: newProductGstRate
      }, selectedSupplierId);
      if (matchedProduct) return {
        ...normalizeSupplierLineIdentifiers(line, isImeiTrackedCategory(matchedProduct.category)),
        productId: matchedProduct.id,
        isNewProduct: false,
        quantity,
        unitCost,
        product: {
          ...matchedProduct,
          gstRate: newProductGstRate,
          isGst: newProductGstRate > 0,
          hsn: proposedProduct.hsn || matchedProduct.hsn || '',
          sellPrice: Number(line.sellPrice) || matchedProduct.sellPrice || 0,
          sellPriceIncludesGst: line.sellPriceIncludesGst !== false
        }
      };
      return { ...normalizeSupplierLineIdentifiers(line, isImeiTrackedCategory(proposedProduct.category)), productId: proposedProduct.id, quantity, unitCost, product: proposedProduct };
    });
    const existingSupplier = supplier;
    const existingBill = editingBillId ? existingSupplier?.purchaseBills?.find(bill => bill.id === editingBillId) : null;
    if (editingBillId && (!existingBill || role !== 'admin')) return;
    const invoiceNumber = inwardInvoiceNumber.trim() || existingBill?.invoiceNumber || `SUP-${Date.now().toString().slice(-6)}`;
    const billId = editingBillId || `BILL-${Date.now()}`;
    const normalizedInvoiceNumber = normalizeSupplierInvoiceNumber(invoiceNumber);
    const supplierIdentity = String(existingSupplier?.gstin || '').replace(/[^a-z0-9]/gi, '').toUpperCase();
    const duplicateEntry = suppliers.flatMap(record => (record.purchaseBills || []).map(bill => ({ supplier: record, bill })))
      .find(({ supplier: record, bill }) => {
        if (bill.id === billId || normalizeSupplierInvoiceNumber(bill.invoiceNumber) !== normalizedInvoiceNumber) return false;
        const sameSupplier = supplierIdentity
          ? String(record.gstin || '').replace(/[^a-z0-9]/gi, '').toUpperCase() === supplierIdentity
          : String(record.id) === String(existingSupplier?.id || selectedSupplierId);
        return sameSupplier;
      });
    if (duplicateEntry) {
      const oldBill = duplicateEntry.bill;
      alert(`Already added: ${oldBill.invoiceNumber || oldBill.id}${oldBill.date ? ` · ${oldBill.date}` : ''} · ₹${Number(oldBill.totalAmount || 0).toLocaleString('en-IN')}. No stock was changed.`);
      return;
    }
    if (validLines.some(line => !line.product || (line.isNewProduct && (!line.product.name || !getSupplierDraftCategory(line))) || !Number.isInteger(line.quantity) || line.quantity < 1 || !Number.isFinite(line.unitCost) || line.unitCost <= 0)) {
      alert('Choose an inventory product or enter a name and category for each new product, then enter a valid quantity and unit cost.');
      return;
    }
    if (!recordHistoryOnly && validLines.some(line => !Number.isFinite(Number(line.sellPrice)) || Number(line.sellPrice) <= 0)) {
      alert('Enter a selling price for every bill product. Existing products are prefilled; new products need a price before they can be added to inventory.');
      return;
    }
    if (validLines.some(line => productGstRate(line.product) > 0 && line.unitCostIncludesGst !== true && line.unitCostIncludesGst !== false)) {
      alert('Choose whether GST is already included in each purchase cost before adding the bill.');
      return;
    }
    if (!recordHistoryOnly) validLines.filter(line => line.isNewProduct).forEach(line => saveCustomCategory(line.product.category));
    if (validLines.some(line => line.identifiers.length > line.quantity || line.imei1Values.length > line.quantity || line.imei2Values.length > line.quantity)) {
      alert('A bill line has more identifiers than received units. Check the spreadsheet quantity and serial/IMEI columns.');
      return;
    }
    const oldBillIdentifiers = new Set((existingBill?.lines || []).flatMap(line => getSupplierLineIdentifiers(line, isImeiTrackedCategory(inventory.find(item => String(item.id) === String(line.productId))?.category)).map(value => String(value).trim().toLowerCase())));
    const existingIdentifiers = recordHistoryOnly ? [] : inventory.flatMap(item => [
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
    const billLines = validLines.map(line => {
      const gstRate = productGstRate(line.product);
      const cost = getPurchaseCostBreakdown(line.unitCost, gstRate, line.unitCostIncludesGst);
      return {
      productId: line.productId,
      lineId: line.id,
      productName: line.product.name,
      supplierProductName: line.importedName || line.product.name,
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
      ...getSupplierBillFinancialFields({ historyOnly: recordHistoryOnly, totalAmount: billTotal, existingBill }),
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
        rack: line.product.rack || 'R-01', bin: line.product.bin || 'B-01', status: 'In Stock', supplierId: selectedSupplierId,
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
        locations: [{ rack: line.product.rack || 'R-01', bin: line.product.bin || 'B-01', qty: line.quantity }],
        receivedDate: inwardDate,
        createdAt: new Date().toISOString(),
        units,
        imeis: imeiTracked ? identifiers : [],
        serialNumbers: imeiTracked ? [] : identifiers,
        barcodes: units.map(unit => unit.barcode),
        barcode: units[0]?.barcode || '',
        codeFormat: 'both',
        qrValue: buildProductScanUrl({ id: line.product.id, barcode: units[0]?.barcode || '' }, '', { addToCart: true }),
        images: line.newProductImage ? { front: true, back: false, v: Date.now() } : null,
        supplierPurchases: [{ supplierId: selectedSupplierId, supplierName: supplier?.name || '', supplierProductName: line.importedName || line.product.name, billId, invoiceNumber, date: inwardDate, recordedAt: new Date().toISOString(), quantity: line.quantity, unitCost: purchaseCost.gross, unitCostEntered: line.unitCost, unitCostIncludesGst: Boolean(line.unitCostIncludesGst), gstRate: productGstRate(line.product) }]
      };
    });
    try {
      await Promise.all(validLines
        .filter(line => !recordHistoryOnly && line.isNewProduct && line.newProductImage)
        .map(line => saveProductImage(line.product.id, 'front', line.newProductImage)));
    } catch (error) {
      alert(`Could not save product photo. No bill or inventory changes were saved. ${error.message || ''}`);
      return;
    }
    setInventory(prev => applySupplierBillInventoryUpdate(prev, recordHistoryOnly, currentInventory => [...newInventoryProducts, ...currentInventory.map(item => {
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
          buyPriceIncludesGst: latestReceived.unitCostIncludesGst,
          gstRate: latestReceived.gstRate,
          isGst: Number(latestReceived.gstRate) > 0,
          ...(latestReceived.hsn ? { hsn: latestReceived.hsn } : {}),
          ...(latestReceived.sellPrice > 0 ? { sellPrice: latestReceived.sellPrice, sellPriceIncludesGst: latestReceived.sellPriceIncludesGst } : {}),
          codeFormat: 'both',
          qrValue: buildProductScanUrl({ id: item.id, barcode: item.barcode && !oldUnitBarcodes.includes(item.barcode) ? item.barcode : (addedUnits[0]?.barcode || '') }, '', { addToCart: true })
        } : {}),
        ...(addedQty ? { supplierId: selectedSupplierId, supplierName: supplier?.name || '' } : {}),
        imeis: imeiTracked ? [...(item.imeis || []).filter(value => !oldIdentifiers.includes(value)), ...appendedIdentifiers] : (item.imeis || []),
        serialNumbers: imeiTracked ? (item.serialNumbers || []) : [...(item.serialNumbers || []).filter(value => !oldIdentifiers.includes(value)), ...appendedIdentifiers],
        barcodes: [...(item.barcodes || []).filter(value => !oldUnitBarcodes.includes(value)), ...addedUnits.map(unit => unit.barcode)],
        barcode: item.barcode && !oldUnitBarcodes.includes(item.barcode) ? item.barcode : (addedUnits[0]?.barcode || ''),
        units: [...existingUnits, ...addedUnits],
        supplierPurchases: [...(item.supplierPurchases || []).filter(purchase => purchase.billId !== billId), ...(addedQty ? [{ supplierId: selectedSupplierId, supplierName: supplier?.name || '', supplierProductName: received[received.length - 1]?.supplierProductName || received[received.length - 1]?.productName || item.name, billId, invoiceNumber, date: inwardDate, recordedAt: new Date().toISOString(), quantity: addedQty, unitCost: totalReceived / addedQty, unitCostEntered: latestReceived.unitCostEntered, unitCostIncludesGst: latestReceived.unitCostIncludesGst, gstRate: latestReceived.gstRate }] : [])]
      };
    })]));

    setSuppliers(prev => {
      const supplierExists = prev.some(item => String(item.id) === String(selectedSupplierId));
      const updatedSupplier = {
        ...supplier,
        balancePayable: getSupplierBillBalancePayable({ historyOnly: recordHistoryOnly, currentBalance: supplier.balancePayable, totalAmount: billTotal, existingBill }),
        purchaseBills: existingBill ? (supplier.purchaseBills || []).map(previous => previous.id === billId ? bill : previous) : [bill, ...(supplier.purchaseBills || [])]
      };
      return supplierExists
        ? prev.map(item => String(item.id) === String(selectedSupplierId) ? updatedSupplier : item)
        : [{ ...updatedSupplier, balancePayable: bill.balanceDue, payments: updatedSupplier.payments || [] }, ...prev];
    });

    alert(recordHistoryOnly
      ? `Recorded historical supplier bill ${invoiceNumber}. Stock, product prices, and payable balances were left unchanged; payment is marked unverified.`
      : existingBill ? `Updated supplier bill ${invoiceNumber}. Stock and payable totals were adjusted.` : `Received ${bill.quantity} units from ${supplier?.name || 'supplier'} and recorded bill ${invoiceNumber}.`);
    setShowInwardModal(false);
    setEditingBillId('');
    setRecordHistoryOnly(false);
    setInwardItems([newInwardLine()]);
    setInwardDocument(null);
    setDetectedSupplierDraft(null);
    setInwardGstHint(null);
    setInwardGstHint(null);
    setInwardInvoiceNumber('');
    setInwardDate(getLocalDateString());
    } finally {
      stockInwardSubmittingRef.current = false;
      setIsSavingInward(false);
    }
  };

  const handleOpenSupplierBill = async attachment => {
    if (!attachment?.id) return;
    try {
      const file = await getSupplierBillDocument(attachment.id);
      if (!file) return alert('This bill document is not available in this browser.');
      const url = URL.createObjectURL(file);
      window.open(url, '_blank', 'noopener,noreferrer');
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (error) {
      alert(`Could not open bill document: ${error.message || 'unknown error'}`);
    }
  };

  const supplierBills = suppliers.flatMap(supplier => (supplier.purchaseBills || []).map(bill => ({
    ...bill,
    supplierId: supplier.id,
    supplierName: supplier.name,
  }))).sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  const supplierBillCount = countUniqueSupplierBills(supplierBills.map(bill => ({ ...bill, invoiceNumber: `${bill.supplierId}:${bill.invoiceNumber || bill.id}` })));
  const filteredSupplierBills = supplierBills.filter(bill => supplierBillFilter === 'all' || bill.supplierId === supplierBillFilter);
  const supplierBillLineCount = filteredSupplierBills.reduce((total, bill) => total + (bill.lines?.length || (bill.productId || bill.productName ? 1 : 0)), 0);
  const unverifiedSupplierBillsCount = supplierBills.filter(isSupplierPaymentUnverified).length;
  const getNetLineSupplierAttribution = (invoice, line, index) => {
    let allocations = line.supplierAllocations || [];
    const stockProduct = inventory.find(product => String(product.id) === String(line.id || line.productId));
    const hasHistoryOnlySource = (stockProduct?.supplierPurchases || []).some(purchase => purchase.historyOnly);
    if (!allocations.length && !hasHistoryOnlySource) {
      const sourceIds = [...new Set([...(stockProduct?.supplierPurchases || []).map(purchase => purchase.supplierId), stockProduct?.supplierId].filter(Boolean).map(String))];
      if (sourceIds.length === 1) {
        const sourceId = sourceIds[0];
        const sourceDates = (stockProduct?.supplierPurchases || [])
          .filter(purchase => String(purchase.supplierId) === sourceId && purchase.date)
          .map(purchase => String(purchase.date).slice(0, 10))
          .sort();
        const invoiceDate = String(invoice.date || '').slice(0, 10);
        const beforeFirstKnownSource = sourceDates.length > 0 && invoiceDate && invoiceDate < sourceDates[0];
        if (!beforeFirstKnownSource && (!sourceDates.length || invoiceDate)) {
          allocations = [{ supplierId: sourceId, supplierName: stockProduct?.supplierName || (stockProduct?.supplierPurchases || []).find(purchase => String(purchase.supplierId) === sourceId)?.supplierName || '', quantity: Number(line.qty || 0) }];
        }
      }
    }
    const returnTransactions = (invoice.returnTransactions || []).filter(entry => Number(entry.originalItemIndex) === index && entry.status !== 'voided');
    return getNetSupplierAllocations({ ...line, supplierAllocations: allocations }, returnTransactions);
  };

  const getReplacementLinesFromReturn = entry => Array.isArray(entry.replacements)
    ? entry.replacements
    : (entry.replacement ? [entry.replacement] : []);

  const supplierSales = useMemo(() => {
    const totals = new Map();
    invoices.forEach(invoice => (invoice.items || []).forEach((line, index) => {
      const attribution = getNetLineSupplierAttribution(invoice, line, index);
      attribution.allocations.forEach(allocation => {
        if (!allocation.supplierId || Number(allocation.quantity || 0) <= 0) return;
        const supplierId = String(allocation.supplierId);
        const supplierTotal = totals.get(supplierId) || { quantity: 0, products: new Map() };
        const productKey = String(line.id || line.productId || line.name);
        const product = supplierTotal.products.get(productKey) || { name: line.name || 'Product', quantity: 0 };
        product.quantity += Number(allocation.quantity || 0);
        supplierTotal.quantity += Number(allocation.quantity || 0);
        supplierTotal.products.set(productKey, product);
        totals.set(supplierId, supplierTotal);
      });
    }));
    invoices.forEach(invoice => (invoice.returnTransactions || []).filter(entry => entry.status !== 'voided').forEach(entry => {
      getReplacementLinesFromReturn(entry).forEach(replacement => (replacement.supplierAllocations || []).forEach(allocation => {
        if (!allocation.supplierId || Number(allocation.quantity || 0) <= 0) return;
        const supplierId = String(allocation.supplierId);
        const supplierTotal = totals.get(supplierId) || { quantity: 0, products: new Map() };
        const productKey = String(replacement.productId || replacement.productName || 'replacement');
        const product = supplierTotal.products.get(productKey) || { name: replacement.productName || 'Replacement product', quantity: 0 };
        product.quantity += Number(allocation.quantity || 0);
        supplierTotal.quantity += Number(allocation.quantity || 0);
        supplierTotal.products.set(productKey, product);
        totals.set(supplierId, supplierTotal);
      }));
    }));
    return totals;
  }, [invoices, inventory]);
  const supplierSaleRows = useMemo(() => invoices.flatMap(invoice => (invoice.items || []).flatMap((line, index) => {
    const attribution = getNetLineSupplierAttribution(invoice, line, index);
    return attribution.allocations.map(allocation => ({
      supplierId: String(allocation.supplierId || ''),
      supplierBillId: String(allocation.supplierBillId || ''),
      invoiceNo: invoice.invoiceNo || invoice.id || 'Invoice',
      date: invoice.date || '',
      customerName: invoice.customerName || 'Counter Customer',
      productId: String(line.id || line.productId || ''),
      productName: line.name || 'Product',
      quantity: Number(allocation.quantity || 0),
    })).filter(row => row.supplierId && row.quantity > 0);
  })).concat(invoices.flatMap(invoice => (invoice.returnTransactions || []).filter(entry => entry.status !== 'voided').flatMap(entry =>
    getReplacementLinesFromReturn(entry).flatMap(replacement => (replacement.supplierAllocations || []).map(allocation => ({
      supplierId: String(allocation.supplierId || ''),
      supplierBillId: String(allocation.supplierBillId || ''),
      invoiceNo: `${invoice.invoiceNo || invoice.id || 'Invoice'} · Replacement`,
      date: invoice.date || entry.date || '',
      customerName: invoice.customerName || 'Counter Customer',
      productName: replacement.productName || 'Replacement product',
      quantity: Number(allocation.quantity || 0),
    })).filter(row => row.supplierId && row.quantity > 0))
  ))).sort((a, b) => String(b.date).localeCompare(String(a.date))), [invoices, inventory]);
  const unattributedSupplierSales = useMemo(() => {
    const totals = new Map();
    invoices.forEach(invoice => (invoice.items || []).forEach((line, index) => {
      const productId = String(line.id || line.productId || '');
      const product = inventory.find(item => String(item.id) === productId);
      const sources = [...new Set([...(product?.supplierPurchases || []).map(purchase => purchase.supplierId), product?.supplierId].filter(Boolean).map(String))];
      if (sources.length < 2) return;
      const unattributed = getNetLineSupplierAttribution(invoice, line, index).unattributedQuantity;
      if (unattributed > 0) totals.set(productId, (totals.get(productId) || 0) + unattributed);
    }));
    invoices.forEach(invoice => (invoice.returnTransactions || []).filter(entry => entry.status !== 'voided').forEach(entry => {
      getReplacementLinesFromReturn(entry).forEach(replacement => {
        const productId = String(replacement.productId || '');
        const product = inventory.find(item => String(item.id) === productId);
        const sources = [...new Set([...(product?.supplierPurchases || []).map(purchase => purchase.supplierId), product?.supplierId].filter(Boolean).map(String))];
        if (sources.length < 2) return;
        const attributed = (replacement.supplierAllocations || []).reduce((sum, allocation) => sum + Number(allocation.quantity || 0), 0);
        const unattributed = replacement.unattributedSupplierQuantity == null
          ? Math.max(0, Number(replacement.quantity || 0) - attributed)
          : Math.max(0, Number(replacement.unattributedSupplierQuantity) || 0);
        if (unattributed > 0) totals.set(productId, (totals.get(productId) || 0) + unattributed);
      });
    }));
    return totals;
  }, [invoices, inventory]);
  const openInwardForSupplier = (supplierId, draftLines = []) => {
    setEditingBillId('');
    setRecordHistoryOnly(false);
    setDetectedSupplierDraft(null);
    setSelectedSupplierId(supplierId || '');
    setInwardItems(draftLines.length ? draftLines.map(draft => {
      const product = inventory.find(item => String(item.id) === String(draft.productId));
      const lastPurchase = (product?.supplierPurchases || []).filter(purchase => String(purchase.supplierId) === String(supplierId)).sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))[0];
      return {
        ...newInwardLine(),
        productId: String(draft.productId || ''),
        quantity: String(draft.quantity || 1),
        unitCost: String(lastPurchase?.unitCostEntered ?? product?.buyCostEntered ?? product?.buyPrice ?? ''),
        unitCostIncludesGst: lastPurchase?.unitCostIncludesGst ?? product?.buyPriceIncludesGst !== false,
        gstInclusionSource: lastPurchase ? 'supplier purchase record' : 'product setting'
      };
    }) : [newInwardLine()]);
    setInwardDocument(null);
    setInwardGstHint(null);
    setInwardInvoiceNumber('');
    setInwardDate(getLocalDateString());
    setShowInwardModal(true);
  };
  const visibleSuppliers = suppliers.filter(supplier => [supplier.name, supplier.contactPerson, supplier.phone, supplier.city, supplier.gstin]
    .some(value => String(value || '').toLowerCase().includes(supplierSearch.trim().toLowerCase())));
  const supplierCategoryOptions = [...new Set([
    ...getAvailableCategories(inventory),
    ...inwardItems.map(line => line.newProductCategory).filter(category => category && category !== '__add_custom__')
  ])].sort((a, b) => a.localeCompare(b));
  const getSupplierLinkedStock = supplierId => inventory.reduce((sum, product) => {
    const sourcedUnits = (product.units || []).filter(unit => String(unit.supplierId || '') === String(supplierId)).length;
    if (sourcedUnits) return sum + sourcedUnits;
    const sourceIds = [...new Set([...(product.supplierPurchases || []).map(purchase => purchase.supplierId), product.supplierId].filter(Boolean).map(String))];
    const hasVerifiedReceipt = String(product.supplierId || '') === String(supplierId)
      || (product.supplierPurchases || []).some(purchase => String(purchase.supplierId || '') === String(supplierId) && !purchase.historyOnly);
    return sourceIds.length === 1 && sourceIds[0] === String(supplierId) && hasVerifiedReceipt ? sum + Number(product.stock || 0) : sum;
  }, 0);
  const selectedSupplier = suppliers.find(supplier => String(supplier.id) === String(selectedSupplierProfileId));
  const selectedSupplierBills = selectedSupplier?.purchaseBills || [];
  const selectedSupplierRecordedBillIds = new Set(selectedSupplierBills.map(bill => String(bill.id)));
  const selectedSupplierRecordedInvoiceNumbers = new Set(selectedSupplierBills.map(bill => normalizeSupplierInvoiceNumber(bill.invoiceNumber)).filter(Boolean));
  const selectedSupplierUnbilledPurchases = inventory.flatMap(product => (product.supplierPurchases || [])
    .filter(purchase => String(purchase.supplierId || '') === String(selectedSupplier?.id || '')
      && !(purchase.billId && selectedSupplierRecordedBillIds.has(String(purchase.billId)))
      && !(purchase.invoiceNumber && selectedSupplierRecordedInvoiceNumbers.has(normalizeSupplierInvoiceNumber(purchase.invoiceNumber))))
    .map(purchase => ({ ...purchase, productName: product.name })));
  const selectedSupplierSales = supplierSales.get(selectedSupplierProfileId) || { quantity: 0, products: new Map() };
  const selectedSupplierBillCount = countUniqueSupplierBills(selectedSupplierBills);
  const selectedSupplierUnitsReceived = selectedSupplierBills.reduce((sum, bill) => sum + Number(bill.quantity || (bill.lines || []).reduce((quantity, line) => quantity + Number(line.quantity || 0), 0)), 0)
    + selectedSupplierUnbilledPurchases.reduce((sum, purchase) => sum + Number(purchase.quantity || 0), 0);
  const selectedSupplierPurchaseValue = selectedSupplierBills.reduce((sum, bill) => sum + Number(bill.totalAmount || 0), 0)
    + selectedSupplierUnbilledPurchases.reduce((sum, purchase) => sum + Number(purchase.unitCost || 0) * Number(purchase.quantity || 0), 0);
  const selectedSupplierBillsDue = selectedSupplierBills.reduce((sum, bill) => sum + Math.max(0, Number(bill.balanceDue ?? Number(bill.totalAmount || 0) - Number(bill.paidAmount || 0)) || 0), 0);
  const selectedSupplierOtherKhataDue = (selectedSupplier?.khataEntries || []).reduce((sum, entry) => sum + Math.max(0, Number(entry.balanceDue ?? Number(entry.amount || 0) - Number(entry.paidAmount || 0)) || 0), 0);
  const selectedSupplierTotalDue = Math.max(0, Number(selectedSupplier?.balancePayable) || 0, selectedSupplierBillsDue + selectedSupplierOtherKhataDue);
  const selectedSupplierInventory = (() => {
    if (!selectedSupplier) return [];
    const rows = new Map();
    const ensureRow = (productId, productName = '') => {
      const key = String(productId || `name:${productName}`);
      if (!rows.has(key)) rows.set(key, { key, productId: productId || '', productName, purchased: 0, purchaseValue: 0, billCount: 0, lastPurchaseDate: '', lastPurchaseQuantity: 0, lastPurchaseUnitCost: null, lastPurchaseInvoiceNumber: '' });
      return rows.get(key);
    };
    [...selectedSupplierBills].sort((a, b) => String(a.date || '').localeCompare(String(b.date || ''))).forEach(bill => {
      const lines = bill.lines?.length ? bill.lines : [{ productId: bill.productId, productName: bill.productName, quantity: bill.quantity, totalAmount: bill.totalAmount }];
      lines.forEach(line => {
        const matchedProduct = findHistoricalBillProductMatch(line, inventory)?.product;
        const row = ensureRow(matchedProduct?.id || line.productId, line.mappedProductName || matchedProduct?.name || line.productName);
        row.productName ||= line.mappedProductName || matchedProduct?.name || line.productName || 'Stock product';
        const lineQuantity = Number(line.quantity || 0);
        const lineTotal = Number(line.totalAmount || (Number(line.unitCost || 0) * lineQuantity));
        row.purchased += lineQuantity;
        row.purchaseValue += lineTotal;
        row.billCount += 1;
        if (String(bill.date || '') >= row.lastPurchaseDate) {
          row.lastPurchaseDate = String(bill.date || '');
          row.lastPurchaseQuantity = lineQuantity;
          row.lastPurchaseUnitCost = Number(line.unitCost ?? (lineQuantity > 0 ? lineTotal / lineQuantity : 0));
          row.lastPurchaseInvoiceNumber = bill.invoiceNumber || '';
        }
      });
    });
    inventory.forEach(product => {
      const purchases = (product.supplierPurchases || []).filter(purchase => String(purchase.supplierId || '') === String(selectedSupplier.id));
      const units = (product.units || []).filter(unit => String(unit.supplierId || '') === String(selectedSupplier.id));
      const isLinked = purchases.length || units.length || String(product.supplierId || '') === String(selectedSupplier.id);
      if (!isLinked) return;
      const row = ensureRow(product.id, product.name);
      row.productName ||= product.name || 'Stock product';
      const unbilledPurchases = purchases.filter(purchase => !(purchase.billId && selectedSupplierRecordedBillIds.has(String(purchase.billId)))
        && !(purchase.invoiceNumber && selectedSupplierRecordedInvoiceNumbers.has(normalizeSupplierInvoiceNumber(purchase.invoiceNumber))));
      [...unbilledPurchases].sort((a, b) => String(a.date || '').localeCompare(String(b.date || ''))).forEach(purchase => {
        const quantity = Number(purchase.quantity || 0);
        row.purchased += quantity;
        row.purchaseValue += Number(purchase.unitCost || 0) * quantity;
        if (String(purchase.date || '') >= row.lastPurchaseDate) {
          row.lastPurchaseDate = String(purchase.date || '');
          row.lastPurchaseQuantity = quantity;
          row.lastPurchaseUnitCost = Number(purchase.unitCost ?? purchase.unitCostEntered ?? 0);
          row.lastPurchaseInvoiceNumber = purchase.invoiceNumber || '';
        }
      });
      if (!row.lastPurchaseDate) row.lastPurchaseDate = purchases.map(purchase => String(purchase.date || '')).sort().at(-1) || '';
      const sourceIds = [...new Set([...(product.supplierPurchases || []).map(purchase => purchase.supplierId), product.supplierId].filter(Boolean).map(String))];
      const availableSupplierUnits = units.filter(unit => !['sold', 'returned', 'removed'].includes(String(unit.status || '').toLowerCase()));
      const hasUnitBatches = (product.units || []).length > 0;
      const hasVerifiedReceipt = String(product.supplierId || '') === String(selectedSupplier.id)
        || purchases.some(purchase => !purchase.historyOnly);
      row.linkedStock = hasUnitBatches
        ? availableSupplierUnits.length
        : sourceIds.length === 1 && sourceIds[0] === String(selectedSupplier.id) && hasVerifiedReceipt
          ? Number(product.stock || 0)
          : null;
      row.currentStock = Number(product.stock || 0);
      row.category = product.category || '—';
      row.sold = selectedSupplierSales.products.get(String(product.id))?.quantity || 0;
      row.unattributedSold = unattributedSupplierSales.get(String(product.id)) || 0;
      row.buyPrice = Number(product.buyPrice || 0);
      row.lastUnitCost ??= Number(product.buyCostEntered ?? product.buyPrice ?? 0);
    });
    return [...rows.values()].sort((a, b) => String(a.productName).localeCompare(String(b.productName)));
  })();
  const selectedSupplierCurrentStock = [...new Map(selectedSupplierInventory
    .filter(row => row.productId && row.currentStock !== undefined)
    .map(row => [String(row.productId), Number(row.currentStock || 0)])).values()]
    .reduce((sum, stock) => sum + stock, 0);
  const getSupplierBillProductRows = bill => {
    const lines = bill.lines?.length ? bill.lines : [{ productId: bill.productId, productName: bill.productName || 'Stock item', quantity: bill.quantity, unitCost: bill.unitCost }];
    const rows = new Map();
    lines.forEach(line => {
      const product = findHistoricalBillProductMatch(line, inventory)?.product || inventory.find(item => String(item.id) === String(line.productId)) || findMatchingInventoryVariant(inventory, { name: line.productName }) || findSupplierAliasMatch(inventory, selectedSupplier?.id, line.productName);
      const key = String(product?.id || line.productId || `name:${line.productName || line.lineId}`);
      const quantity = Number(line.quantity || 0);
      const unitCost = Number(line.unitCostEntered ?? line.unitCost ?? (quantity ? Number(line.totalAmount || 0) / quantity : 0));
      const row = rows.get(key) || { key, product, name: product?.name || line.mappedProductName || line.productName || 'Stock item', quantity: 0, purchaseCost: 0 };
      row.quantity += quantity;
      row.purchaseCost += unitCost * quantity;
      rows.set(key, row);
    });
    return [...rows.values()].map(row => {
      const saleRows = supplierSaleRows.filter(sale => sale.supplierId === String(selectedSupplier?.id || '')
        && sale.supplierBillId === String(bill.id)
        && sale.productId === String(row.product?.id || row.key));
      const units = (row.product?.units || []).filter(unit => String(unit.supplierBillId || '') === String(bill.id));
      const activeUnits = units.filter(unit => !['sold', 'returned', 'removed'].includes(String(unit.status || '').toLowerCase()));
      const soldUnits = units.filter(unit => String(unit.status || '').toLowerCase() === 'sold');
      const exactUnitCoverage = units.length >= row.quantity;
      return {
        ...row,
        unitCost: row.quantity ? row.purchaseCost / row.quantity : 0,
        sold: saleRows.length ? saleRows.reduce((sum, sale) => sum + sale.quantity, 0) : (exactUnitCoverage ? soldUnits.length : null),
        stockLeft: exactUnitCoverage ? activeUnits.length : null,
        currentStock: row.product ? Number(row.product.stock || 0) : null
      };
    });
  };
  const openSupplierProfile = supplierId => {
    setSelectedSupplierBillDetail(null);
    setSelectedSupplierProfileId(supplierId);
  };

  const handleRecordSupplierPayment = event => {
    event.preventDefault();
    if (role !== 'admin' || !selectedSupplier) return;
    const amount = Math.round((Number(supplierPaymentAmount) + Number.EPSILON) * 100) / 100;
    if (!(amount > 0)) { alert('Enter a payment amount greater than zero.'); return; }
    if (supplierPaymentMode === 'UPI' && !supplierPaymentReference.trim()) { alert('Enter the UPI UTR / transaction reference.'); return; }
    const reference = supplierPaymentReference.trim();
    const note = [reference ? `Reference: ${reference}` : '', supplierPaymentNote.trim()].filter(Boolean).join(' · ');
    const result = applySupplierPayment(selectedSupplier, {
      id: `SUPPAY-${Date.now()}`,
      date: getLocalDateString(),
      amount,
      mode: supplierPaymentMode,
      note
    });
    if (!result.success) { alert(result.reason); return; }
    setSuppliers(previous => previous.map(supplier => String(supplier.id) === String(selectedSupplier.id) ? result.supplier : supplier));
    setShowSupplierPaymentModal(false);
    setSupplierPaymentAmount('');
    setSupplierPaymentMode('Cash');
    setSupplierPaymentReference('');
    setSupplierPaymentNote('');
    alert(`Supplier payment of ₹${amount.toLocaleString('en-IN')} recorded.`);
  };

  return (
    <div style={{ padding: '1.25rem', display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
      
      {/* Sleek Minimalist Title Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.6rem' }}>
          <h2 style={{ fontSize: '1.25rem', fontWeight: 800 }}>{activeSubTab === 'suppliers' ? 'Supplier Portal' : 'Shop Expenses'}</h2>
          <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
            {activeSubTab === 'suppliers' ? `${suppliers.length} supplier records` : `Total Outflow: ₹${totalExpenses.toLocaleString()}`}
          </span>
        </div>

        <div style={{ display: 'flex', gap: '0.45rem' }}>
          {activeSubTab === 'expenses' && <button
            onClick={() => setShowExpenseModal(true)}
            className="btn-primary"
            style={{ padding: '0.45rem 0.9rem', fontSize: '0.82rem' }}
          >
            <Plus size={15} />
            <span>Add Expense</span>
          </button>}

          {activeSubTab === 'suppliers' && <button
            onClick={() => openInwardForSupplier('')}
            className="btn-primary"
            style={{ padding: '0.45rem 0.9rem', fontSize: '0.82rem' }}
          >
            <Truck size={14} color="#F8F1DF" aria-hidden="true" />
            <span>Receive Stock & Add Bill</span>
          </button>}
          {activeSubTab === 'suppliers' && <button onClick={() => { setEditingSupplierId(''); setSuppName(''); setSuppContact(''); setSuppPhone(''); setSuppCity(''); setSuppGstin(''); setShowSupplierModal(true); }} className="btn-outline" style={{ fontSize: '0.82rem' }}><Plus size={14} /> Add Supplier</button>}
        </div>
      </div>

      {/* Expenses Table */}
      {activeSubTab === 'expenses' && (
        <div className="illoca-card" style={{ padding: '1rem', overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.88rem' }}>
            <thead>
              <tr style={{ borderBottom: '2px solid var(--border-color)', textAlign: 'left', color: 'var(--text-secondary)' }}>
                <th style={{ padding: '0.65rem 0.5rem' }}>Date</th>
                <th style={{ padding: '0.65rem 0.5rem' }}>Category</th>
                <th style={{ padding: '0.65rem 0.5rem' }}>Name</th>
                <th style={{ padding: '0.65rem 0.5rem' }}>Amount (₹)</th>
                <th style={{ padding: '0.65rem 0.5rem' }}>Paid By</th>
                <th style={{ padding: '0.65rem 0.5rem' }}>Notes / Description</th>
                <th style={{ padding: '0.65rem 0.5rem', textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {expenses.map(exp => (
                <tr key={exp.id} style={{ borderBottom: '1px solid var(--border-color)' }}>
                  <td style={{ padding: '0.75rem 0.5rem', color: 'var(--text-secondary)' }}>{exp.date}</td>
                  <td style={{ padding: '0.75rem 0.5rem' }}>
                    <span className="mono-tag">{exp.category}</span>
                  </td>
                  <td style={{ padding: '0.75rem 0.5rem' }}>{exp.payeeName || '—'}</td>
                  <td style={{ padding: '0.75rem 0.5rem', fontWeight: 700, color: 'var(--status-red)', fontSize: '0.95rem' }}>
                    ₹{exp.amount.toLocaleString()}
                  </td>
                  <td style={{ padding: '0.75rem 0.5rem' }}>{exp.paidBy}</td>
                  <td style={{ padding: '0.75rem 0.5rem', color: 'var(--text-secondary)' }}>{exp.notes}</td>
                  <td style={{ padding: '0.75rem 0.5rem', textAlign: 'right' }}>
                    {role === 'admin' && (
                      <button 
                        onClick={() => handleDeleteExpense(exp.id)} 
                        className="btn-outline"
                        style={{ padding: '0.25rem 0.45rem', color: 'var(--status-red)' }}
                      >
                        <Trash2 size={13} />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Suppliers Table */}
      {activeSubTab === 'suppliers' && (
        <>
        <div className="illoca-card" style={{ padding: '1rem' }}>
          <div className="supplier-section-heading">
            <div>
              <h3 style={{ margin: '0 0 0.25rem', fontSize: '1.05rem' }}>Supplier purchasing & sell-through</h3>
              <p style={{ margin: 0, maxWidth: 760, color: 'var(--text-secondary)', fontSize: '0.8rem', lineHeight: 1.55 }}>Track bills, stock received, units sold, and outstanding balances for each supplier.</p>
            </div>
            <span className="supplier-record-count">{visibleSuppliers.length} <span>of {suppliers.length} suppliers</span></span>
          </div>
          <div className="supplier-search-row"><label className="supplier-search-field"><Search size={16} aria-hidden="true" /><input className="input-field" value={supplierSearch} onChange={event => setSupplierSearch(event.target.value)} placeholder="Search suppliers by name, phone, or city" aria-label="Search suppliers by name, phone, or city" /></label></div>
          {visibleSuppliers.length ? <div className="supplier-overview-grid">{visibleSuppliers.map(supplier => {
            const bills = supplier.purchaseBills || [];
            const billCount = countUniqueSupplierBills(bills);
            const unitsReceived = bills.reduce((sum, bill) => sum + Number(bill.quantity || (bill.lines || []).reduce((qty, line) => qty + Number(line.quantity || 0), 0)), 0);
            const purchaseValue = bills.reduce((sum, bill) => sum + Number(bill.totalAmount || 0), 0);
            const sales = supplierSales.get(supplier.id) || { quantity: 0, products: new Map() };
            const linkedStock = getSupplierLinkedStock(supplier.id);
            return <article key={supplier.id} className="supplier-overview-card">
              <div className="supplier-card-header">
                <div className="supplier-card-identity"><h4>{supplier.name}</h4><p>{supplier.contactPerson || 'No contact'}{supplier.phone ? ` · ${supplier.phone}` : ''}{supplier.city ? ` · ${supplier.city}` : ''}</p></div>
                <div className="supplier-card-actions"><button type="button" className="btn-outline" onClick={() => editSupplier(supplier)}>Edit</button><button type="button" className="btn-primary" onClick={() => openInwardForSupplier(supplier.id)}><Plus size={14} /> Add bill</button>{role === 'admin' && <button type="button" className="btn-outline supplier-delete-button" onClick={() => deleteSupplier(supplier)} title={`Delete ${supplier.name}`} aria-label={`Delete supplier ${supplier.name}`} style={{ color: 'var(--status-red)', borderColor: 'rgba(188, 67, 58, 0.45)', padding: '0.4rem' }}><Trash2 size={15} /></button>}</div>
              </div>
              <div className="supplier-metric-grid">
                <div className="supplier-metric"><span>Bills</span><strong>{billCount}</strong></div>
                <div className="supplier-metric"><span>Units received</span><strong>{unitsReceived}</strong></div>
                <div className="supplier-metric"><span>Stock linked</span><strong>{linkedStock}</strong></div>
                <div className="supplier-metric"><span>Units sold</span><strong>{sales.quantity}</strong></div>
              </div>
              <div className="supplier-financial-summary">
                <div><span>Total purchases</span><strong>₹{purchaseValue.toLocaleString('en-IN')}</strong></div>
                <div><span>Outstanding</span><strong className={Number(supplier.balancePayable) > 0 ? 'supplier-balance-due' : ''}>₹{(Number(supplier.balancePayable) || 0).toLocaleString('en-IN')}</strong></div>
              </div>
              <button type="button" className="supplier-history-link" onClick={() => openSupplierProfile(supplier.id)}>View bills, inventory & sales history <ChevronDown size={15} aria-hidden="true" /></button>
            </article>;
          })}</div> : <div style={{ color: 'var(--text-secondary)' }}>{suppliers.length ? 'No suppliers match this search.' : 'Add a supplier, then record their purchase bills here.'}</div>}
        </div>
        <div className="illoca-card" style={{ padding: '1rem', overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.88rem' }}>
            <thead>
              <tr style={{ borderBottom: '2px solid var(--border-color)', textAlign: 'left', color: 'var(--text-secondary)' }}>
                <th style={{ padding: '0.65rem 0.5rem' }}>Supplier Name</th>
                <th style={{ padding: '0.65rem 0.5rem' }}>Contact Person & Phone</th>
                <th style={{ padding: '0.65rem 0.5rem' }}>City / Hub</th>
                <th style={{ padding: '0.65rem 0.5rem' }}>GSTIN</th>
                <th style={{ padding: '0.65rem 0.5rem' }}>Bills</th>
                <th style={{ padding: '0.65rem 0.5rem' }}>Units Sold</th>
                <th style={{ padding: '0.65rem 0.5rem' }}>Action</th>
              </tr>
            </thead>
            <tbody>
              {visibleSuppliers.map(sup => (
                <tr key={sup.id} style={{ borderBottom: '1px solid var(--border-color)' }}>
                  <td style={{ padding: '0.75rem 0.5rem', fontWeight: 600 }}>{sup.name}</td>
                  <td style={{ padding: '0.75rem 0.5rem' }}>
                    <div>{sup.contactPerson || '—'}</div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)' }}>{sup.phone}</div>
                  </td>
                  <td style={{ padding: '0.75rem 0.5rem' }}>{sup.city}</td>
                  <td style={{ padding: '0.75rem 0.5rem', fontFamily: 'var(--font-mono)', fontSize: '0.8rem' }}>{sup.gstin || '—'}</td>
                  <td style={{ padding: '0.75rem 0.5rem' }}>{countUniqueSupplierBills(sup.purchaseBills)}</td>
                  <td style={{ padding: '0.75rem 0.5rem', fontWeight: 700 }}>{supplierSales.get(sup.id)?.quantity || 0}</td>
                  <td style={{ padding: '0.75rem 0.5rem' }}><div style={{ display: 'flex', gap: 5 }}><button type="button" className="btn-outline" onClick={() => editSupplier(sup)} style={{ padding: '0.3rem 0.5rem' }}>Edit</button><button type="button" className="btn-outline" onClick={() => openInwardForSupplier(sup.id)} style={{ padding: '0.3rem 0.5rem' }}><Plus size={13} /> Add bill</button></div></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
          <div className="illoca-card" style={{ padding: '1rem', overflowX: 'auto' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: '0.75rem' }}><h3 style={{ margin: 0, fontSize: '1rem' }}>Received Products & Supplier Bills ({supplierBillFilter === 'all' ? supplierBillCount : countUniqueSupplierBills(filteredSupplierBills.map(bill => ({ ...bill, invoiceNumber: `${bill.supplierId}:${bill.invoiceNumber || bill.id}` })))} bills · {supplierBillLineCount} product lines)</h3><select className="input-field" value={supplierBillFilter} onChange={event => setSupplierBillFilter(event.target.value)} style={{ width: 'auto', minWidth: 190 }}><option value="all">All suppliers</option>{suppliers.map(supplier => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}</select></div>
          {unverifiedSupplierBillsCount > 0 && <p role="status" style={{ margin: '0 0 0.75rem', padding: '0.65rem 0.8rem', borderRadius: 8, background: 'rgba(184, 133, 28, 0.12)', color: 'var(--text-primary)', fontSize: '0.82rem' }}>{unverifiedSupplierBillsCount} recovered bill(s) have unverified payment status. Their total is recorded, but no payment or payable balance was inferred.</p>}
          {filteredSupplierBills.length ? <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.84rem' }}>
            <thead><tr style={{ textAlign: 'left', color: 'var(--text-secondary)', borderBottom: '2px solid var(--border-color)' }}>
              <th style={{ padding: '0.6rem' }}>Date</th><th style={{ padding: '0.6rem' }}>Supplier</th><th style={{ padding: '0.6rem' }}>Bill / Invoice No.</th><th style={{ padding: '0.6rem' }}>Products Received</th><th style={{ padding: '0.6rem', textAlign: 'right' }}>Qty</th><th style={{ padding: '0.6rem', textAlign: 'right' }}>Bill Total</th><th style={{ padding: '0.6rem', textAlign: 'right' }}>Paid</th><th style={{ padding: '0.6rem', textAlign: 'right' }}>Due (Khata)</th><th style={{ padding: '0.6rem' }}>Actions</th>
            </tr></thead>
            <tbody>{filteredSupplierBills.map(bill => {
              const needsMapping = (bill.lines || []).some(line => {
                const product = inventory.find(item => String(item.id) === String(line.productId));
                return !product || !(product.supplierPurchases || []).some(purchase => String(purchase.billId || '') === String(bill.id) && String(purchase.sourceLineId || '') === String(line.lineId || ''));
              });
              return <tr key={bill.id} style={{ borderBottom: '1px solid var(--border-color)' }}>
                <td style={{ padding: '0.65rem' }}>{bill.date || '—'}</td><td style={{ padding: '0.65rem', fontWeight: 600 }}>{bill.supplierName}</td><td style={{ padding: '0.65rem' }}><div>{bill.invoiceNumber || 'No invoice number'}</div>{bill.attachment?.name && <div title={bill.attachment.name} style={{ marginTop: 3, color: 'var(--text-secondary)', fontSize: '0.72rem', overflowWrap: 'anywhere' }}>{bill.attachment.name}</div>}{isSupplierPaymentUnverified(bill) && <div style={{ marginTop: 3, color: 'var(--status-orange, #9a6a00)', fontSize: '0.72rem', fontWeight: 600 }}>Payment unverified</div>}</td><td style={{ padding: '0.65rem' }}>{bill.lines?.length ? bill.lines.map(line => `${line.productName}${line.mappedProductName ? ` → ${line.mappedProductName}` : ''} × ${line.quantity}`).join(', ') : bill.productName}</td><td style={{ padding: '0.65rem', textAlign: 'right' }}>{bill.quantity}</td><td style={{ padding: '0.65rem', textAlign: 'right' }}>₹{(Number(bill.totalAmount) || 0).toLocaleString()}</td><td style={{ padding: '0.65rem', textAlign: 'right' }}>{isSupplierPaymentUnverified(bill) ? 'Unverified' : `₹${(Number(bill.paidAmount) || 0).toLocaleString()}`}</td><td style={{ padding: '0.65rem', textAlign: 'right', fontWeight: 700 }}>{isSupplierPaymentUnverified(bill) ? 'Unverified' : `₹${(Number(bill.balanceDue ?? Number(bill.totalAmount || 0) - Number(bill.paidAmount || 0)) || 0).toLocaleString()}`}</td><td style={{ padding: '0.65rem' }}><div style={{ display: 'flex', gap: 5, alignItems: 'center', flexWrap: 'wrap' }}>{bill.attachment && <button type="button" onClick={() => handleOpenSupplierBill(bill.attachment)} className="btn-outline" style={{ padding: '0.3rem 0.45rem' }}><FileCheck size={13} /> Open file</button>}{role === 'admin' && <button type="button" onClick={() => editSupplierBill(bill.supplierId, bill)} className="btn-outline" style={{ padding: '0.3rem 0.45rem' }}>Edit</button>}{role === 'admin' && bill.lines?.length > 0 && needsMapping && <button type="button" onClick={() => openHistoricalMapping(bill.supplierId, bill)} className="btn-primary" style={{ padding: '0.3rem 0.45rem' }}>Map products</button>}{!bill.attachment && role !== 'admin' ? '—' : null}</div></td>
              </tr>;
            })}</tbody>
          </table> : <div style={{ color: 'var(--text-secondary)', textAlign: 'center', padding: '1.5rem' }}>No supplier bills yet. Use “Receive Stock & Add Bill” when products arrive.</div>}
        </div>
        </>
      )}

      {selectedSupplier && (
        <div
          className="drawer-overlay"
          role="presentation"
          onMouseDown={event => { if (event.target === event.currentTarget) { setSelectedSupplierBillDetail(null); setSelectedSupplierProfileId(''); } }}
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem', zIndex: 2400 }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="supplier-profile-title"
            onMouseDown={event => event.stopPropagation()}
            className="illoca-card animate-fade-in supplier-profile-dialog"
            style={{ width: 'min(1120px, 100%)', maxHeight: '92vh', overflowY: 'auto', padding: '1.1rem', background: 'var(--surface-primary)' }}
          >
            <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap', paddingBottom: 12, borderBottom: '1px solid var(--border-color)' }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}><Building2 size={19} color="var(--accent-primary)" /><h2 id="supplier-profile-title" style={{ margin: 0, fontSize: '1.18rem' }}>{selectedSupplier.name}</h2></div>
                <div style={{ marginTop: 5, color: 'var(--text-secondary)', fontSize: '0.82rem' }}>{[selectedSupplier.contactPerson, selectedSupplier.phone, selectedSupplier.city, selectedSupplier.gstin && `GSTIN ${selectedSupplier.gstin}`].filter(Boolean).join(' · ') || 'Supplier details'}</div>
              </div>
              <div style={{ display: 'flex', gap: 7, flexShrink: 0 }}>
                {role === 'admin' && <button type="button" className="btn-outline" disabled={selectedSupplierTotalDue <= 0} onClick={() => { setSupplierPaymentAmount(''); setSupplierPaymentMode('Cash'); setSupplierPaymentReference(''); setSupplierPaymentNote(''); setShowSupplierPaymentModal(true); }}>Record payment</button>}
                <button type="button" className="btn-outline" onClick={() => { setSelectedSupplierBillDetail(null); setSelectedSupplierProfileId(''); editSupplier(selectedSupplier); }}>Edit supplier</button>
                <button type="button" className="btn-primary" onClick={() => { setSelectedSupplierBillDetail(null); setSelectedSupplierProfileId(''); openInwardForSupplier(selectedSupplier.id); }}><Plus size={14} /> Add bill</button>
                <button type="button" className="btn-outline" aria-label="Close supplier profile" onClick={() => { setSelectedSupplierBillDetail(null); setSelectedSupplierProfileId(''); }}><X size={17} /></button>
              </div>
            </header>

            <div className="supplier-profile-summary" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(130px,1fr))', gap: 8, marginTop: 12 }}>
              {[
                ['Bills', selectedSupplierBillCount],
                ['Units bought', selectedSupplierUnitsReceived],
                ['Current stock', selectedSupplierCurrentStock],
                ['Units sold', selectedSupplierSales.quantity],
              ].map(([label, value]) => <div key={label} style={{ padding: '0.8rem 0.9rem', border: '1px solid var(--border-color)', borderRadius: 14, background: 'var(--surface-secondary, var(--surface-primary))' }}><small style={{ color: 'var(--text-secondary)' }}>{label}</small><strong style={{ display: 'block', fontSize: '1.25rem', marginTop: 3 }}>{value}</strong></div>)}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginTop: 8, color: 'var(--text-secondary)', fontSize: '0.82rem' }}><span>Purchase ₹{selectedSupplierPurchaseValue.toLocaleString('en-IN')}</span><span>Due ₹{selectedSupplierTotalDue.toLocaleString('en-IN')}</span></div>
            <div role="group" aria-label="Supplier details" className="supplier-profile-tabs" style={{ marginTop: 14 }}>
              <span aria-hidden="true" className={`supplier-profile-tab-highlight supplier-profile-tab-highlight-${supplierProfileTab}`} />
              <button type="button" aria-pressed={supplierProfileTab === 'invoices'} className={`supplier-profile-tab ${supplierProfileTab === 'invoices' ? 'active' : ''}`} onClick={() => setSupplierProfileTab('invoices')}>Invoices <span>{selectedSupplierBillCount}</span></button>
              <button type="button" aria-pressed={supplierProfileTab === 'stock'} className={`supplier-profile-tab ${supplierProfileTab === 'stock' ? 'active' : ''}`} onClick={() => setSupplierProfileTab('stock')}>Stock &amp; sales</button>
              <button type="button" aria-pressed={supplierProfileTab === 'payments'} className={`supplier-profile-tab ${supplierProfileTab === 'payments' ? 'active' : ''}`} onClick={() => setSupplierProfileTab('payments')}>Payments</button>
            </div>

            {supplierProfileTab === 'stock' && <section role="tabpanel" style={{ marginTop: 14 }}>
              <h3 style={{ margin: '0 0 8px', fontSize: '0.98rem' }}>Products</h3>
              <div style={{ overflowX: 'auto', border: '1px solid var(--border-color)', borderRadius: 10 }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.8rem', minWidth: 570 }}>
                  <thead><tr style={{ textAlign: 'left', color: 'var(--text-secondary)', borderBottom: '1px solid var(--border-color)' }}><th style={{ padding: 9 }}>Product</th><th style={{ padding: 9 }}>Bought</th><th style={{ padding: 9 }}>Sold*</th><th style={{ padding: 9 }}>Bill stock left</th><th style={{ padding: 9 }}>Stock now</th><th style={{ padding: 9 }}>Last cost</th></tr></thead>
                  <tbody>{selectedSupplierInventory.length ? selectedSupplierInventory.map(product => <tr key={product.key} style={{ borderBottom: '1px solid var(--border-color)' }}>
                    <td style={{ padding: 9, fontWeight: 700 }}>{product.productName}{!product.currentStock && product.currentStock !== 0 ? <small style={{ display: 'block', color: 'var(--status-red)' }}>Not linked</small> : null}</td>
                    <td style={{ padding: 9 }}>{product.purchased}</td>
                    <td style={{ padding: 9 }}>{product.sold || 0}{product.unattributedSold ? <small style={{ display: 'block', color: 'var(--text-secondary)' }}>+{product.unattributedSold} unlinked</small> : null}</td>
                    <td style={{ padding: 9 }}>{product.linkedStock == null ? 'Not traced' : product.linkedStock}</td>
                    <td style={{ padding: 9 }}>{product.currentStock ?? '—'}</td>
                    <td style={{ padding: 9 }}>{product.lastPurchaseUnitCost == null ? '—' : `₹${Number(product.lastPurchaseUnitCost).toLocaleString('en-IN')}`}</td>
                  </tr>) : <tr><td colSpan="6" style={{ padding: 14, textAlign: 'center', color: 'var(--text-secondary)' }}>No linked products yet.</td></tr>}</tbody>
                </table>
              </div>
              <small style={{ display: 'block', marginTop: 6, color: 'var(--text-secondary)' }}>*Sold counts are linked to saved sales records. Bill stock shows only quantities tracked to that supplier batch.</small>
            </section>}
            {supplierProfileTab === 'invoices' && <section role="tabpanel" style={{ marginTop: 14 }}>
              <h3 style={{ margin: '0 0 8px', fontSize: '0.98rem' }}>Supplier invoices</h3>
              {selectedSupplierBills.length ? <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))', gap: 8 }}>{[...selectedSupplierBills].sort((a, b) => String(b.date || '').localeCompare(String(a.date || ''))).map(bill => {
                const quantity = bill.quantity || (bill.lines || []).reduce((sum, line) => sum + Number(line.quantity || 0), 0);
                const isSelected = String(selectedSupplierBillDetail?.id) === String(bill.id);
                return <button key={bill.id} type="button" aria-expanded={isSelected} onClick={() => setSelectedSupplierBillDetail(current => String(current?.id) === String(bill.id) ? null : bill)} className={isSelected ? 'btn-primary' : 'btn-outline'} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, borderRadius: 16, padding: '0.8rem 0.95rem', textAlign: 'left' }}><span><strong style={{ display: 'block' }}>{bill.invoiceNumber || 'Supplier bill'}</strong><small style={{ display: 'block', marginTop: 3, color: isSelected ? 'rgba(255,255,255,.8)' : 'var(--text-secondary)' }}>{bill.date || 'Date unavailable'} · {quantity} units</small></span><strong>₹{Number(bill.totalAmount || 0).toLocaleString('en-IN')}</strong></button>;
              })}</div> : <div style={{ padding: 12, border: '1px solid var(--border-color)', borderRadius: 12, color: 'var(--text-secondary)' }}>No invoices saved.</div>}
              {selectedSupplierBillDetail && <section aria-label={`Invoice ${selectedSupplierBillDetail.invoiceNumber || ''} details`} style={{ marginTop: 10, padding: 12, border: '1px solid var(--border-color)', borderRadius: 14, background: 'var(--surface-secondary, var(--surface-primary))' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
                  <div><h4 style={{ margin: 0, fontSize: '0.95rem' }}>{selectedSupplierBillDetail.invoiceNumber || 'Supplier invoice'}</h4><small style={{ color: 'var(--text-secondary)' }}>{selectedSupplierBillDetail.date || 'Date unavailable'}</small></div>
                  <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', fontSize: '0.8rem' }}><span>Bill total <strong>₹{Number(selectedSupplierBillDetail.totalAmount || 0).toLocaleString('en-IN')}</strong></span><span>Paid <strong>{isSupplierPaymentUnverified(selectedSupplierBillDetail) ? 'Unverified' : `₹${Number(selectedSupplierBillDetail.paidAmount || 0).toLocaleString('en-IN')}`}</strong></span><span>Due <strong>{isSupplierPaymentUnverified(selectedSupplierBillDetail) ? 'Unverified' : `₹${Number(selectedSupplierBillDetail.balanceDue ?? Number(selectedSupplierBillDetail.totalAmount || 0) - Number(selectedSupplierBillDetail.paidAmount || 0)).toLocaleString('en-IN')}`}</strong></span></div>
                    {role === 'admin' && <button type="button" className="btn-outline" onClick={() => editSupplierBill(selectedSupplierId, selectedSupplierBillDetail)} style={{ padding: '0.35rem 0.6rem', fontSize: '0.74rem' }}>Link products / update stock</button>}
                  </div>
                </div>
                <div style={{ overflowX: 'auto', border: '1px solid var(--border-color)', borderRadius: 10, background: 'var(--surface-primary)' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 650, fontSize: '0.8rem' }}>
                    <thead><tr style={{ textAlign: 'left', color: 'var(--text-secondary)', borderBottom: '1px solid var(--border-color)' }}><th style={{ padding: 8 }}>Product</th><th style={{ padding: 8 }}>Bought</th><th style={{ padding: 8 }}>Sold*</th><th style={{ padding: 8 }}>Bill stock left</th><th style={{ padding: 8 }}>Stock now</th><th style={{ padding: 8 }}>Buy cost / unit</th><th style={{ padding: 8, textAlign: 'right' }}>Line amount</th></tr></thead>
                    <tbody>{getSupplierBillProductRows(selectedSupplierBillDetail).map(row => <tr key={row.key} style={{ borderBottom: '1px solid var(--border-color)' }}><td style={{ padding: 8, fontWeight: 650 }}>{row.name}{!row.product && <small style={{ display: 'block', color: 'var(--status-orange, #9a6a00)' }}>Inventory link needed · select Link products above</small>}</td><td style={{ padding: 8 }}>{row.quantity}</td><td style={{ padding: 8 }}>{row.sold ?? 'Not traced'}</td><td style={{ padding: 8 }}>{row.stockLeft ?? 'Not tracked by bill'}</td><td style={{ padding: 8 }}>{row.currentStock ?? '—'}</td><td style={{ padding: 8 }}>₹{row.unitCost.toLocaleString('en-IN')}</td><td style={{ padding: 8, textAlign: 'right', fontWeight: 650 }}>₹{(row.quantity * row.unitCost).toLocaleString('en-IN')}</td></tr>)}</tbody>
                    <tfoot><tr><td colSpan="6" style={{ padding: 8, textAlign: 'right', fontWeight: 700 }}>Items total</td><td style={{ padding: 8, textAlign: 'right', fontWeight: 700 }}>₹{getSupplierBillProductRows(selectedSupplierBillDetail).reduce((sum, row) => sum + row.quantity * row.unitCost, 0).toLocaleString('en-IN')}</td></tr></tfoot>
                  </table>
                </div>
                <small style={{ display: 'block', marginTop: 7, color: 'var(--text-secondary)' }}>*Sales and bill stock are shown only when saved records identify the invoice. “Not traced” means the source records don’t identify it reliably.</small>
                {selectedSupplierBillDetail.attachment && <button type="button" className="btn-outline" onClick={() => handleOpenSupplierBill(selectedSupplierBillDetail.attachment)} style={{ marginTop: 8 }}><FileCheck size={14} /> {selectedSupplierBillDetail.attachment.name || 'View source bill'}</button>}
              </section>}
            </section>}

            {supplierProfileTab === 'payments' && <section role="tabpanel" style={{ marginTop: 16 }}>
              <h3 style={{ margin: '0 0 8px', fontSize: '0.98rem' }}>Supplier payment history</h3>
              {selectedSupplier.payments?.length ? <div style={{ overflowX: 'auto', border: '1px solid var(--border-color)', borderRadius: 10 }}><table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.8rem', minWidth: 500 }}>
                <thead><tr style={{ textAlign: 'left', color: 'var(--text-secondary)', borderBottom: '1px solid var(--border-color)' }}><th style={{ padding: 9 }}>Date</th><th style={{ padding: 9 }}>Mode</th><th style={{ padding: 9 }}>Reference / note</th><th style={{ padding: 9, textAlign: 'right' }}>Paid</th></tr></thead>
                <tbody>{[...selectedSupplier.payments].sort((a, b) => String(b.date || '').localeCompare(String(a.date || ''))).map(payment => <tr key={payment.id} style={{ borderBottom: '1px solid var(--border-color)' }}><td style={{ padding: 9 }}>{payment.date || '—'}</td><td style={{ padding: 9 }}>{payment.mode || '—'}</td><td style={{ padding: 9 }}>{payment.note || '—'}</td><td style={{ padding: 9, textAlign: 'right', fontWeight: 700 }}>₹{Number(payment.amount || 0).toLocaleString('en-IN')}</td></tr>)}</tbody>
              </table></div> : <div style={{ padding: 12, border: '1px solid var(--border-color)', borderRadius: 10, color: 'var(--text-secondary)' }}>No supplier payments recorded.</div>}
              {selectedSupplier.khataEntries?.length > 0 && <div style={{ marginTop: 10, border: '1px solid var(--border-color)', borderRadius: 10, padding: 10 }}><strong style={{ fontSize: '0.82rem' }}>Other supplier Khata entries</strong><div style={{ display: 'grid', gap: 5, marginTop: 6 }}>{selectedSupplier.khataEntries.map(entry => <div key={entry.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, fontSize: '0.78rem' }}><span>{entry.date || '—'} · {entry.description || 'Khata adjustment'}</span><span>₹{Number(entry.amount || 0).toLocaleString('en-IN')} · Due ₹{Number(entry.balanceDue ?? Number(entry.amount || 0) - Number(entry.paidAmount || 0)).toLocaleString('en-IN')}</span></div>)}</div></div>}
            </section>}
          </section>
        </div>
      )}

      {showSupplierPaymentModal && selectedSupplier && (
        <div className="drawer-overlay" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem' }}>
          <form onSubmit={handleRecordSupplierPayment} role="dialog" aria-modal="true" className="illoca-card animate-fade-in" style={{ maxWidth: '520px', maxHeight: '90vh', overflowY: 'auto', overscrollBehavior: 'contain', width: '100%', padding: '1.25rem', background: 'var(--surface-primary)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: '1rem', borderBottom: '1px solid var(--border-color)', paddingBottom: '0.75rem' }}>
              <div><h3 style={{ margin: 0, fontSize: '1.1rem' }}>Record Supplier Payment</h3><small style={{ color: 'var(--text-secondary)' }}>{selectedSupplier.name}</small></div>
              <button type="button" onClick={() => setShowSupplierPaymentModal(false)} className="btn-outline" aria-label="Close payment form" style={{ padding: '0.2rem 0.5rem' }}>✕</button>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 10 }}>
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

      {historicalMapping && (() => {
        const supplier = suppliers.find(item => String(item.id) === String(historicalMapping.supplierId));
        const bill = supplier?.purchaseBills?.find(item => String(item.id) === String(historicalMapping.billId));
        if (!supplier || !bill) return null;
        const suggestionsByLine = new Map(historicalMapping.suggestions.map(item => [String(item.lineId), item]));
        const mappedCount = Object.values(historicalMappingChoices).filter(Boolean).length;
        return <div className="drawer-overlay" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) setHistoricalMapping(null); }} style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem', zIndex: 2500 }}>
          <section role="dialog" aria-modal="true" aria-labelledby="historical-mapping-title" className="illoca-card animate-fade-in" style={{ width: 'min(1050px, 100%)', maxHeight: '92vh', overflowY: 'auto', padding: '1.1rem', background: 'var(--surface-primary)' }}>
            <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, borderBottom: '1px solid var(--border-color)', paddingBottom: 10 }}>
              <div><h2 id="historical-mapping-title" style={{ margin: 0, fontSize: '1.15rem' }}>Map supplier bill to existing stock</h2><p style={{ margin: '5px 0 0', color: 'var(--text-secondary)', fontSize: '0.8rem' }}>{supplier.name} · {bill.invoiceNumber || bill.id} · {bill.date || 'Date not recorded'}</p></div>
              <button type="button" className="btn-outline" aria-label="Close product mapping" onClick={() => setHistoricalMapping(null)}>✕</button>
            </header>
            <p role="note" style={{ margin: '10px 0', padding: 10, borderRadius: 8, background: 'var(--surface-secondary, #f5f7f6)', fontSize: '0.78rem', lineHeight: 1.5 }}><strong>History-only link.</strong> It attaches the supplier and bill reference to the selected existing product. It does not add stock or change current buy cost, selling price, GST, invoice amount, payment, or supplier balance. Green suggestions are selected only when the product ID or a unique name-and-cost match is available; check every selection before saving.</p>
            <div style={{ display: 'grid', gap: 8, maxHeight: '58vh', overflowY: 'auto', paddingRight: 3 }}>
              {(bill.lines || []).map((line, index) => {
                const suggestion = suggestionsByLine.get(String(line.lineId));
                const selectedId = historicalMappingChoices[line.lineId] || '';
                const selectedProduct = inventory.find(product => String(product.id) === String(selectedId));
                const search = String(historicalMappingSearches[line.lineId] || '').trim().toLowerCase();
                const searchedProducts = search ? inventory.filter(product => [product.name, product.model, product.brand, product.barcode, product.id, ...(product.barcodes || [])].filter(Boolean).some(value => String(value).toLowerCase().includes(search))).slice(0, 16) : [];
                const candidateIds = new Set([...(suggestion?.suggestions || []).map(item => String(item.productId)), ...searchedProducts.map(product => String(product.id)), ...(selectedId ? [String(selectedId)] : [])]);
                const candidateProducts = inventory.filter(product => candidateIds.has(String(product.id)));
                return <div key={line.lineId || index} className="illoca-card" style={{ display: 'grid', gridTemplateColumns: 'minmax(210px, 1fr) minmax(300px, 1.25fr)', gap: 10, padding: 10, alignItems: 'center' }}>
                  <div><strong style={{ fontSize: '0.82rem' }}>{line.productName || `Bill line ${index + 1}`}</strong><div style={{ color: 'var(--text-secondary)', fontSize: '0.74rem', marginTop: 3 }}>{Number(line.quantity || 0)} pcs · bill buy ₹{Number(line.unitCostEntered ?? line.unitCost ?? 0).toLocaleString('en-IN')} / unit</div><div style={{ color: suggestion?.suggestedProductId ? 'var(--status-green)' : 'var(--status-orange, #9a6a00)', fontSize: '0.71rem', marginTop: 3 }}>{suggestion?.confidence === 'existing-id' ? 'Existing product ID' : suggestion?.confidence === 'exact-name-and-cost' ? 'Suggested: exact name and cost' : suggestion?.confidence === 'unique-name-and-cost' ? 'Suggested: unique name and cost' : 'Review required: no unique high-confidence match'}</div></div>
                  <div><label style={{ display: 'block', fontWeight: 700, fontSize: '0.72rem' }}>Search existing inventory<input className="input-field" value={historicalMappingSearches[line.lineId] || ''} onChange={event => setHistoricalMappingSearches(previous => ({ ...previous, [line.lineId]: event.target.value }))} style={{ marginTop: 4 }} placeholder="Name, model, barcode, or product ID" aria-label={`Search inventory for ${line.productName}`} /><select className="input-field" value={selectedId} onChange={event => setHistoricalMappingChoices(previous => ({ ...previous, [line.lineId]: event.target.value }))} style={{ marginTop: 4 }} aria-label={`Existing inventory product for ${line.productName}`}><option value="">Leave unmatched</option>{candidateProducts.map(product => <option key={product.id} value={product.id}>{product.name} · ID {product.id} · buy ₹{Number(product.buyCostEntered ?? product.buyPrice ?? 0).toLocaleString('en-IN')} · stock {Number(product.stock || 0)}</option>)}</select>{selectedProduct && <div style={{ marginTop: 3, color: 'var(--text-secondary)', fontSize: '0.7rem' }}>Current supplier sources: {[...(selectedProduct.supplierPurchases || []).map(purchase => purchase.supplierName), selectedProduct.supplierName].filter(Boolean).filter((name, i, all) => all.indexOf(name) === i).join(', ') || 'none recorded'} · bill cost remains ₹{Number(line.unitCostEntered ?? line.unitCost ?? 0).toLocaleString('en-IN')}.</div>}</label></div>
                </div>;
              })}
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginTop: 12, flexWrap: 'wrap' }}><span style={{ color: 'var(--text-secondary)', fontSize: '0.78rem' }}>{mappedCount} of {(bill.lines || []).length} lines selected</span><div style={{ display: 'flex', gap: 8 }}><button type="button" className="btn-outline" onClick={() => setHistoricalMapping(null)}>Cancel</button><button type="button" className="btn-primary" disabled={!mappedCount} onClick={saveHistoricalMapping}>Save {mappedCount} historical link{mappedCount === 1 ? '' : 's'}</button></div></div>
          </section>
        </div>;
      })()}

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
              <button type="button" onClick={() => { setShowInwardModal(false); setEditingBillId(''); setRecordHistoryOnly(false); }} className="btn-outline" aria-label="Close stock inward form" style={{ padding: '0.2rem 0.5rem', color: 'var(--status-red)', borderColor: 'rgba(188, 67, 58, 0.45)' }}>✕</button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem', marginBottom: '1.25rem' }}>
              <div>
                <label style={{ fontSize: '0.75rem', fontWeight: 600, display: 'block', marginBottom: '0.25rem' }}>Select Supplier</label>
                <select 
                  value={selectedSupplierId} 
                  onChange={(e) => {
                    const value = e.target.value;
                    if (value !== detectedSupplierDraft?.id) setDetectedSupplierDraft(null);
                    setSelectedSupplierId(value);
                  }}
                  required
                  disabled={Boolean(editingBillId)}
                  className="input-field"
                >
                  <option value="">-- Choose Supplier --</option>
                  {suppliers.map(s => <option key={s.id} value={s.id}>{s.name} ({s.city})</option>)}
                  {detectedSupplierDraft && <option value={detectedSupplierDraft.id}>{detectedSupplierDraft.name || 'Detected supplier'} · New from invoice</option>}
                </select>
                {selectedInwardSupplier && <div className="illoca-card" style={{ marginTop: 7, padding: '0.65rem 0.75rem', background: 'var(--bg-main)', fontSize: '0.72rem' }}>
                  <strong style={{ display: 'block', marginBottom: 4 }}>{detectedSupplierDraft?.id === selectedSupplierId ? 'Supplier detected on invoice · will be saved with this bill' : 'Selected supplier'}</strong>
                  {detectedSupplierDraft?.id === selectedSupplierId ? <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 6 }}>
                    <input className="input-field" value={detectedSupplierDraft.name} onChange={event => setDetectedSupplierDraft(previous => ({ ...previous, name: event.target.value }))} placeholder="Supplier name *" aria-label="Invoice supplier name" required />
                    <input className="input-field" value={detectedSupplierDraft.gstin} onChange={event => setDetectedSupplierDraft(previous => ({ ...previous, gstin: event.target.value.toUpperCase() }))} placeholder="GSTIN" aria-label="Invoice supplier GSTIN" />
                    <input className="input-field" value={detectedSupplierDraft.phone} onChange={event => setDetectedSupplierDraft(previous => ({ ...previous, phone: event.target.value }))} placeholder="Phone" aria-label="Invoice supplier phone" />
                    <input className="input-field" value={detectedSupplierDraft.city} onChange={event => setDetectedSupplierDraft(previous => ({ ...previous, city: event.target.value }))} placeholder="City / address" aria-label="Invoice supplier city" />
                  </div> : <div>{[selectedInwardSupplier.name, selectedInwardSupplier.gstin, selectedInwardSupplier.phone, selectedInwardSupplier.city].filter(Boolean).join(' · ') || 'Supplier details not recorded'}</div>}
                </div>}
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

              {role === 'admin' && !editingBillId && <div className="illoca-card" style={{ padding: '0.75rem', background: 'var(--bg-main)' }}>
                <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, fontWeight: 700, fontSize: '0.78rem' }}>
                  <input type="checkbox" checked={recordHistoryOnly} onChange={event => setRecordHistoryOnly(event.target.checked)} />
                  Record a past purchase bill without changing inventory
                </label>
                <div style={{ margin: '0.35rem 0 0 1.55rem', color: 'var(--text-secondary)', fontSize: '0.7rem', lineHeight: 1.4 }}>
                  {recordHistoryOnly
                    ? 'Saves supplier bill details only. Does not add stock, change product costs or selling prices, or create a payable; payment status is marked unverified.'
                    : 'Use this for new stock receipts. To enter a historical bill for products already in inventory, turn this on first.'}
                </div>
              </div>}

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
                      <label style={{ fontSize: '0.7rem', fontWeight: 600 }}>{line.isNewProduct && line.importedName ? `Product name ${index + 1} *` : `Search inventory product ${index + 1} *`}</label>
                      {(() => {
                        const selectedProduct = inventory.find(product => String(product.id) === String(line.productId));
                        if (line.isNewProduct && line.importedName) return <input className="input-field" required value={line.newProductName || ''} onChange={event => updateInwardLine(line.id, { newProductName: event.target.value })} aria-label={`Product name ${index + 1}`} />;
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
                            forceNewProduct: false,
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
                            value={supplierProductSearch[line.id] ?? (line.isNewProduct ? line.newProductName : selectedProduct ? `${selectedProduct.brand || ''} ${selectedProduct.name || ''}`.trim() : '')}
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
                          {searchText && <div style={{ position: 'absolute', zIndex: 30, top: '100%', left: 0, right: 0, maxHeight: 260, overflowY: 'auto', background: 'var(--card-bg, #fff)', border: '1px solid var(--border-color)', borderRadius: 8, boxShadow: '0 8px 24px rgba(0,0,0,.16)' }}>
                            {matchingProducts.length ? matchingProducts.map(product => {
                              const purchase = getSupplierPurchase(product);
                              const purchaseSupplier = purchase?.supplierName || suppliers.find(supplier => String(supplier.id) === String(purchase?.supplierId))?.name;
                              return <button key={product.id} type="button" onClick={() => selectProduct(product)} style={{ width: '100%', textAlign: 'left', padding: '0.55rem 0.65rem', background: 'transparent', border: 0, borderBottom: '1px solid var(--border-color)', cursor: 'pointer', color: 'var(--text-primary)' }}>
                                <span style={{ display: 'block', fontWeight: 700 }}>{product.brand ? `${product.brand} · ` : ''}{product.name}</span>
                                <span style={{ display: 'block', fontSize: '0.68rem', color: 'var(--text-secondary)', marginTop: 2 }}>
                                  Stock {product.stock ?? 0}{purchaseSupplier ? ` · From ${purchaseSupplier} · Last rate ₹${Number(purchase?.unitCost || 0).toLocaleString('en-IN')}` : ' · No purchase history for this supplier'}
                                </span>
                              </button>;
                            }) : <div style={{ padding: '0.65rem', fontSize: '0.75rem', color: 'var(--text-secondary)' }}>{line.isNewProduct ? 'No existing match. This invoice item will be created in inventory when you receive the bill.' : 'No matching inventory product. Add it as a new product below.'}</div>}
                          </div>}
                        </>;
                      })()}
                      {line.productId && !line.isNewProduct && <button type="button" className="btn-outline" onClick={() => { updateInwardLine(line.id, { productId: '', isNewProduct: false }); setSupplierProductSearch(previous => { const next = { ...previous }; delete next[line.id]; return next; }); }} style={{ marginTop: 4, padding: '0.25rem 0.45rem', fontSize: '0.68rem' }}>Clear selection</button>}
                      {!line.isNewProduct && (!line.productId || line.importedName) && <button type="button" className="btn-outline" onClick={() => {
                        updateInwardLine(line.id, { productId: `NEW-${line.id}`, isNewProduct: true, forceNewProduct: true, newProductName: line.importedName || line.newProductName, sellPriceIncludesGst: true });
                        setSupplierProductSearch(previous => ({ ...previous, [line.id]: '' }));
                      }} style={{ marginTop: 4, padding: '0.25rem 0.45rem', fontSize: '0.68rem' }}>＋ Create separate product</button>}
                      {line.isNewProduct && line.importedName && <button type="button" className="btn-outline" onClick={() => updateInwardLine(line.id, { productId: '', isNewProduct: false, forceNewProduct: false })} style={{ marginTop: 4, padding: '0.25rem 0.45rem', fontSize: '0.68rem' }}>Choose existing product</button>}
                      {line.isNewProduct && <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2,minmax(0,1fr))', gap: 6, marginTop: 6 }}>
                        {!line.importedName && <input className="input-field" value={line.newProductName} onChange={event => updateInwardLine(line.id, { newProductName: event.target.value })} placeholder="Product name *" required aria-label={`New product ${index + 1} name`} />}
                        <select className="input-field" value={line.newProductCategory} onChange={event => updateInwardLine(line.id, { newProductCategory: event.target.value, newProductCategoryCustom: '' })} required aria-label={`New product ${index + 1} category`}>
                          <option value="">Choose category *</option>
                          {supplierCategoryOptions.map(category => <option key={category} value={category}>{category}</option>)}
                          <option value="__add_custom__">Other · Add new category</option>
                        </select>
                        {line.newProductCategory === '__add_custom__' && <input className="input-field" value={line.newProductCategoryCustom || ''} onChange={event => updateInwardLine(line.id, { newProductCategoryCustom: event.target.value })} onBlur={event => {
                          const category = event.target.value.trim();
                          if (!category) return;
                          saveCustomCategory(category);
                          updateInwardLine(line.id, { newProductCategory: category, newProductCategoryCustom: '' });
                        }} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); } }} placeholder="Type new category name *" required aria-label={`New category name for product ${index + 1}`} />}
                        <input className="input-field" value={line.newProductBrand} onChange={event => updateInwardLine(line.id, { newProductBrand: event.target.value })} placeholder="Brand (optional)" aria-label={`New product ${index + 1} brand`} />
                        <input className="input-field" type="text" inputMode="numeric" maxLength={8} value={line.newProductHsn || ''} onChange={event => updateInwardLine(line.id, { newProductHsn: event.target.value.replace(/\D/g, '').slice(0, 8) })} placeholder="HSN code (optional)" aria-label={`New product ${index + 1} HSN code`} />
                        <select className="input-field" value={line.newProductGstRate} onChange={event => updateInwardLine(line.id, { newProductGstRate: event.target.value })} aria-label={`New product ${index + 1} GST rate`} required><option value="">Choose GST rate *</option><option value="0">Non-GST</option><option value="5">5% GST</option><option value="12">12% GST</option><option value="18">18% GST</option><option value="28">28% GST</option></select>
                        <label style={{ fontSize: '0.68rem' }}>Rack<input className="input-field" value={line.newProductRack || 'R-01'} onChange={event => updateInwardLine(line.id, { newProductRack: event.target.value })} placeholder="R-01" aria-label={`Rack for new product ${index + 1}`} /></label>
                        <label style={{ fontSize: '0.68rem' }}>Bin<input className="input-field" value={line.newProductBin || 'B-01'} onChange={event => updateInwardLine(line.id, { newProductBin: event.target.value })} placeholder="B-01" aria-label={`Bin for new product ${index + 1}`} /></label>
                        <div style={{ gridColumn: '1 / -1', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <label style={{ fontSize: '0.68rem', fontWeight: 600 }}>Product photo · optional
                            <input type="file" accept="image/*" capture="environment" aria-label={`Optional photo for new product ${index + 1}`} style={{ display: 'block', maxWidth: '100%', marginTop: 3, fontSize: '0.68rem' }} onChange={async event => {
                              const file = event.target.files?.[0];
                              if (!file) return;
                              try {
                                const image = await compressImageFile(file);
                                updateInwardLine(line.id, { newProductImage: image, newProductImageError: '' });
                              } catch (error) {
                                updateInwardLine(line.id, { newProductImageError: error.message || 'Could not read this photo.' });
                              } finally {
                                event.target.value = '';
                              }
                            }} />
                          </label>
                          {line.newProductImage && <><img src={line.newProductImage} alt={`New product ${index + 1} preview`} style={{ width: 42, height: 42, objectFit: 'cover', borderRadius: 6, border: '1px solid var(--border-color)' }} /><button type="button" className="btn-outline" onClick={() => updateInwardLine(line.id, { newProductImage: '' })} style={{ padding: '0.25rem 0.4rem', fontSize: '0.65rem' }}>Remove photo</button></>}
                          {line.newProductImageError && <span role="alert" style={{ color: 'var(--status-red)', fontSize: '0.68rem' }}>{line.newProductImageError}</span>}
                        </div>
                        <SupplierIdentifierSlots line={line} index={index} category={getSupplierDraftCategory(line)} updateInwardLine={updateInwardLine} />
                      </div>}
                      {line.productId && !line.isNewProduct && (() => {
                        const product = inventory.find(item => String(item.id) === String(line.productId));
                        const mobile = isImeiTrackedCategory(product?.category);
                        return <div style={{ marginTop: 7 }}>
                          <SupplierIdentifierSlots line={line} index={index} category={product?.category} updateInwardLine={updateInwardLine} />
                        </div>;
                      })()}
                    </div>
                    <div>
                      <label style={{ fontSize: '0.7rem', fontWeight: 600 }}>Qty *</label>
                      <input type="number" min="1" step="1" value={line.quantity} onChange={event => updateInwardLine(line.id, { quantity: event.target.value })} required className="input-field" />
                    </div>
                    <div>
                      <label style={{ fontSize: '0.7rem', fontWeight: 600 }}>Supplier unit cost (as billed) ₹ *</label>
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
                            {Number(line.unitCost) > 0 && <div style={{ marginTop: 6, padding: '0.55rem 0.65rem', border: '1px solid #E5D8B6', borderRadius: 8, background: '#FFF9E8', color: '#34423C' }}>
                              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                                <strong style={{ fontSize: '0.72rem' }}>GST on this bill · {rate}%{line.billGstRate != null ? ' · detected' : ''}</strong>
                                {line.unitCostIncludesGst !== null && <span style={{ fontSize: '0.64rem', color: '#0C5B43', fontWeight: 700 }}>{line.unitCostIncludesGst ? 'Included in supplier cost' : 'Added to supplier cost'}</span>}
                              </div>
                              {line.unitCostIncludesGst === null
                                ? <div style={{ fontSize: '0.67rem', marginTop: 3 }}>GST rate found; confirm whether the billed unit cost includes GST to calculate the amount accurately.</div>
                                : <>
                                  <div style={{ fontSize: '0.72rem', fontWeight: 800, marginTop: 3 }}>₹{cost.gst.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} GST / unit · ₹{(cost.gst * (Number(line.quantity) || 0)).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} GST on {Number(line.quantity) || 0} units</div>
                                  <div style={{ fontSize: '0.63rem', color: 'var(--text-secondary)', marginTop: 2 }}>Taxable cost ₹{cost.taxable.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} + GST ₹{cost.gst.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} = landed cost ₹{cost.gross.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} per unit</div>
                                </>}
                            </div>}
                          </> : line.isNewProduct && line.newProductGstRate === ''
                            ? <div style={{ fontSize: '0.62rem', color: 'var(--status-orange, #A45C19)', marginTop: 4 }}>Choose the product GST rate above. GST and landed cost will be calculated separately.</div>
                            : <div style={{ fontSize: '0.62rem', color: 'var(--text-muted)', marginTop: 4 }}>No GST applies to this product.</div>}
                        </>;
                      })()}
                    </div>
                    <div>
                      <label style={{ fontSize: '0.7rem', fontWeight: 600 }}>Selling price ₹</label>
                      <input type="number" min="0.01" step="0.01" required={!recordHistoryOnly} value={line.sellPrice || (!line.isNewProduct ? inventory.find(product => String(product.id) === String(line.productId))?.sellPrice || '' : '')} onChange={event => updateInwardLine(line.id, { sellPrice: event.target.value })} placeholder="e.g. 150" className="input-field" aria-label={`Selling price for product ${index + 1}`} />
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
              <button type="button" onClick={() => { setShowInwardModal(false); setEditingBillId(''); setRecordHistoryOnly(false); }} className="btn-outline">Cancel</button>
              <button type="submit" className="btn-primary" disabled={isSavingInward} style={{ padding: '0.65rem 1.4rem' }}>
                {isSavingInward ? 'Saving…' : editingBillId ? 'Save Bill Changes' : recordHistoryOnly ? 'Record Bill Only' : 'Inward to Stock'}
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
                <label style={{ fontSize: '0.75rem', fontWeight: 600, display: 'block', marginBottom: '0.25rem' }}>Phone Number (optional)</label>
                <input
                  type="text"
                  placeholder="Leave blank if not listed"
                  value={suppPhone}
                  onChange={(e) => setSuppPhone(e.target.value)}
                  className="input-field"
                />
                <small style={{ color: 'var(--text-muted)' }}>Add it later if unavailable; don’t guess a number.</small>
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

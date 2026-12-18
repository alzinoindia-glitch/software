import { getLocalDateString } from '../utils/dateUtils';
import { getNextInvoiceNumber } from '../utils/invoiceNumbering';
import { hasInvoiceStockChanges, reconcileCustomerAfterInvoiceEdit } from '../utils/invoiceEditAccounting';
import React, { lazy, Suspense, useState, useEffect, useRef, useMemo, useDeferredValue } from 'react';
import { 
  Search, 
  ShoppingCart, 
  Plus, 
  Minus, 
  Trash2, 
  Printer, 
  QrCode, 
  CreditCard, 
  IndianRupee, 
  User, 
  Phone, 
  FileText, 
  CheckCircle2, 
  Share2, 
  AlertCircle,
  Tag,
  Sparkles,
  ArrowRight,
  Edit2,
  History,
  Save,
  X,
  ShieldCheck,
  Check,
  SlidersHorizontal,
  ChevronDown,
  Layers,
  Calendar,
  Copy,
  Landmark,
  Percent,
  Clock,
  Image as ImageIcon,
  Barcode,
  Camera,
  Zap
} from 'lucide-react';
import confetti from 'canvas-confetti';
import { getUpiQrUrl } from '../utils/barcode';
import { HardwareBarcodeScannerEngine, playDeviceBeep } from '../utils/hardwareDevices';
const CameraBarcodeScannerModal = lazy(() => import('./CameraBarcodeScannerModal'));
import { openWhatsAppInvoice } from '../utils/whatsappAutomation';
import { lookupProductByBarcodeOrImei } from '../utils/productSuggestions';
import { applySaleDiscount, getPurchaseCostBreakdown, getSalePriceBreakdown, splitSaleLinesByTaxClass } from '../utils/gstPricing';
import { findProductFromScan, STANDARD_PRODUCT_TERMS_PRESETS, normalizeProductTerms } from '../utils/productTerms';
import { BASE_CATEGORIES, isImeiTrackedCategory, isUsedMobileProduct, normalizeProductCategory, productCategoriesMatch } from '../utils/customTaxonomy';
import { getSupplierUnitCostBreakdown } from '../utils/supplierAccounting';
import { getInvoiceSettlement } from '../utils/invoicePayments';
import { getGrossSaleProfit, getInvoiceProfitSummary } from '../utils/profitAccounting';
import { getSupabaseClient } from '../utils/supabaseClient';

const getPosGstRate = item => {
  const rate = Number(item?.gstRate);
  if (Number.isFinite(rate)) return Math.max(0, rate);
  return item?.isGst === false ? 0 : 18;
};
const getPosIsGst = item => item?.isGst === false ? false : (item?.isGst === true || getPosGstRate(item) > 0);
const getPosPriceIncludesGst = (item, defaultValue) => typeof item?.priceIncludesGst === 'boolean' ? item.priceIncludesGst : defaultValue;

const isMobileStockCategory = category => {
  return isImeiTrackedCategory(category);
};

const normalizeTrackedIdentifiers = value => {
  const entries = Array.isArray(value) ? value : (typeof value === 'string' ? value.split(/[\n,;]+/) : []);
  return [...new Set(entries.flatMap(entry => {
    if (typeof entry === 'string') return [entry.trim()];
    if (!entry || typeof entry !== 'object') return [];
    return [entry.imei1, entry.imei2, entry.imei, entry.serialNumber].map(item => String(item || '').trim());
  }).filter(Boolean))];
};

const POS_CATEGORY_LABELS = {
  'Mobile Accessories': 'Accessories',
  'Home Appliances': 'Appliances',
};

const normalizePosSearch = value => String(value ?? '')
  .normalize('NFKD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, ' ')
  .trim();

function getPosCategoryBucket(item) {
  if (isUsedMobileProduct(item)) return 'Used Mobiles';
  const category = normalizeProductCategory(item.category);
  if (BASE_CATEGORIES.some(baseCategory => productCategoriesMatch(category, baseCategory))) return category;
  if (/accessor|cable|charg(er|ing)/i.test(category)) return 'Mobile Accessories';
  if (/appliance|television|washing machine|refrigerator/i.test(category)) return 'Home Appliances';
  if (/spare part/i.test(category)) return 'Spare Parts';
  if (/tablet/i.test(category)) return 'Tablets';
  if (/universal/i.test(category)) return 'Universal';
  if (isMobileStockCategory(category)) return 'New Mobiles';
  return 'Other';
}

export default function PosBilling({ 
  inventory, 
  setInventory, 
  customers, 
  setCustomers, 
  invoices, 
  setInvoices, 
  shopConfig, 
  role,
  onPrintInvoice,
  quickBillProduct,
  clearQuickBillProduct
}) {
  // Navigation: 'register' (Active Counter) | 'invoices' (Past Invoices Archive & Edit)
  const [activePosTab, setActivePosTab] = useState('register');
  
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [selectedSubcategory, setSelectedSubcategory] = useState('All');
  const [cart, setCart] = useState([]);
  const [catalogLimit, setCatalogLimit] = useState(48);
  
  // Billing Type: GST Invoice vs Non-GST Estimate
  const [billingType, setBillingType] = useState('gst'); // 'gst' | 'non-gst'
  const [priceIncludesGst, setPriceIncludesGst] = useState(true);

  // Customer details
  const [customerName, setCustomerName] = useState('Counter Customer');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerAddress, setCustomerAddress] = useState('Bodhan, Telangana');
  const [customerGstin, setCustomerGstin] = useState('');
  const [showMoreCustomerFields, setShowMoreCustomerFields] = useState(false);
  const [customerMatchHint, setCustomerMatchHint] = useState(null);
  
  // Invoice remarks / notes
  const [invoiceNotes, setInvoiceNotes] = useState('');
  const [showNotesField, setShowNotesField] = useState(false);

  // Billing options
  const [paymentMode, setPaymentMode] = useState('UPI'); // Cash | UPI | Card | Khata | Split | EMI
  const [paidAmount, setPaidAmount] = useState(0);
  const [discount, setDiscount] = useState(0);
  const [spinCouponCode, setSpinCouponCode] = useState('');
  const [spinCoupon, setSpinCoupon] = useState(null);
  const [spinCouponStatus, setSpinCouponStatus] = useState('');
  const [isInterstate, setIsInterstate] = useState(false);
  
  // Checkout modal / complete state
  const [showPaymentVerifyModal, setShowPaymentVerifyModal] = useState(false);
  const [cashReceivedAmount, setCashReceivedAmount] = useState(0);
  const [sendInvoiceWhatsApp, setSendInvoiceWhatsApp] = useState(false);
  const [upiTxnRef, setUpiTxnRef] = useState('');
  const [upiVerified, setUpiVerified] = useState(false);
  const [copiedUpi, setCopiedUpi] = useState(false);
  const [cardAuthCode, setCardAuthCode] = useState('');
  const [splitCashAmount, setSplitCashAmount] = useState(0);
  const [splitUpiAmount, setSplitUpiAmount] = useState(0);
  const [splitUpiTxnRef, setSplitUpiTxnRef] = useState('');
  const [splitVerified, setSplitVerified] = useState(false);
  const [advancePaymentAmount, setAdvancePaymentAmount] = useState('');
  const [advancePaymentMethod, setAdvancePaymentMethod] = useState('Cash');
  const [advancePaymentReference, setAdvancePaymentReference] = useState('');
  const [advancePaymentConfirmed, setAdvancePaymentConfirmed] = useState(false);

  // Multi-Bank UPI & Standee QR state
  const upiAccountsList = useMemo(() => {
    if (shopConfig.upiAccounts && shopConfig.upiAccounts.length > 0) {
      return shopConfig.upiAccounts;
    }
    return [{
      id: 'default',
      bankName: shopConfig.bankName || 'Primary Bank (HDFC)',
      upiId: shopConfig.upiId || 'alzino.bodhan@okhdfcbank',
      accountName: shopConfig.name || 'ALZINO MOBILES',
      qrCodeImage: shopConfig.qrCodeImage || null,
      isDefault: true
    }];
  }, [shopConfig]);

  const [selectedUpiAccountId, setSelectedUpiAccountId] = useState(() => {
    const list = (shopConfig.upiAccounts && shopConfig.upiAccounts.length > 0)
      ? shopConfig.upiAccounts
      : [{ id: 'default', isDefault: true }];
    return (list.find(a => a.isDefault) || list[0]).id;
  });

  const [qrDisplayMode, setQrDisplayMode] = useState('dynamic'); // 'dynamic' | 'standee'

  const currentUpiAccount = useMemo(() => {
    return upiAccountsList.find(a => a.id === selectedUpiAccountId) || upiAccountsList[0];
  }, [upiAccountsList, selectedUpiAccountId]);


  // EMI Financing State (Manual Counter Entry)
  const [emiFinancier, setEmiFinancier] = useState('Bajaj Finserv');
  const [customFinancier, setCustomFinancier] = useState('');
  const [emiDownPayment, setEmiDownPayment] = useState(0);
  const [emiDownPaymentMode, setEmiDownPaymentMode] = useState('Cash'); // Cash | UPI
  const [emiDownPaymentUpiRef, setEmiDownPaymentUpiRef] = useState('');
  const [emiTenureMonths, setEmiTenureMonths] = useState(6);
  const [emiMonthlyAmount, setEmiMonthlyAmount] = useState(0);
  const [emiApprovalCode, setEmiApprovalCode] = useState('');
  const [emiCustomerAadhaar, setEmiCustomerAadhaar] = useState('');
  const [emiVerified, setEmiVerified] = useState(false);
  const [showCheckoutModal, setShowCheckoutModal] = useState(false);
  const [completedInvoice, setCompletedInvoice] = useState(null);
  const [completedInvoices, setCompletedInvoices] = useState([]);

  // Custom / Unlisted Item Modal State
  const [showAddCustomModal, setShowAddCustomModal] = useState(false);
  const [customItemName, setCustomItemName] = useState('');
  const [customItemPrice, setCustomItemPrice] = useState('');
  const [customItemBuyCost, setCustomItemBuyCost] = useState('0');
  const [customItemQty, setCustomItemQty] = useState('1');
  const [customItemHsn, setCustomItemHsn] = useState('851712');
  const [customItemWarranty, setCustomItemWarranty] = useState('');
  const [customItemImei, setCustomItemImei] = useState('');

  // Editing Line Item Modal / Inline state
  const [editingLineItemId, setEditingLineItemId] = useState(null);
  const [tempLineName, setTempLineName] = useState('');
  const [tempLineWarranty, setTempLineWarranty] = useState('');
  const [tempCustomImei, setTempCustomImei] = useState('');

  // Past Invoices & Edit Invoice Modal State
  const [invoiceSearchTerm, setInvoiceSearchTerm] = useState('');
  const [editingInvoiceModal, setEditingInvoiceModal] = useState(false);
  const [invoiceToEdit, setInvoiceToEdit] = useState(null);
  const [scanNotification, setScanNotification] = useState('');
  
  const searchInputRef = useRef(null);
  const scanHandlerRef = useRef(null);
  const finalizingSaleRef = useRef(false);

  useEffect(() => {
    if (cart.length === 0) finalizingSaleRef.current = false;
  }, [cart.length]);

  // Tax Filter: 'all' | 'gst' | 'non-gst'
  const [posTaxFilter, setPosTaxFilter] = useState('all');
  const [showPosCameraScanner, setShowPosCameraScanner] = useState(false);
  const deferredSearchTerm = useDeferredValue(searchTerm);

  // Keep the POS category picker limited to the standard stock groups.
  const categories = useMemo(() => {
    const populated = new Set(inventory.map(getPosCategoryBucket));
    return ['All', ...BASE_CATEGORIES.filter(category => populated.has(category)), ...(populated.has('Other') ? ['Other'] : [])];
  }, [inventory]);

  const subcategories = useMemo(() => {
    if (selectedCategory === 'All') return [];
    const values = inventory
      .filter(item => getPosCategoryBucket(item) === selectedCategory)
      .map(item => selectedCategory === 'Other' ? (item.subCategory || item.category) : item.subCategory)
      .map(value => String(value || '').trim())
      .filter(Boolean);
    return [...new Set(values)].sort((a, b) => a.localeCompare(b));
  }, [inventory, selectedCategory]);

  // Build the searchable text once per inventory update instead of rebuilding
  // a large identifier string on every key stroke.
  const productSearchIndex = useMemo(() => inventory.map(item => {
    const units = Array.isArray(item.units) ? item.units : [];
    const serials = [item.serialNumber, item.serialNumbers, item.imei, item.imeis, item.barcodes]
      .flatMap(value => Array.isArray(value) ? value : [value])
      .flatMap(value => value && typeof value === 'object'
        ? [value.imei, value.imei1, value.imei2, value.serialNumber, value.barcode]
        : [value]);
    const unitDetails = units.flatMap(unit => [
      unit?.name, unit?.productName, unit?.model, unit?.variant, unit?.color,
      unit?.imei, unit?.imei1, unit?.imei2, unit?.serialNumber, unit?.barcode,
      unit?.sku, unit?.productCode
    ]);
    const searchableText = normalizePosSearch([
      item.name, item.productName, item.title, item.brand, item.model,
      item.modelNumber, item.variant, item.color, item.ram, item.storage,
      item.category, item.subCategory, item.description, item.barcode,
      item.sku, item.productCode, item.hsnCode, ...serials, ...unitDetails
    ].filter(value => value != null && value !== '').join(' '));
    return { item, searchableText };
  }), [inventory]);
  const inventoryById = useMemo(() => new Map(inventory.map(item => [item.id, item])), [inventory]);

  // Search all products by their labels and identifiers, regardless of the
  // current browse category or GST chip. Those filters still apply to browsing.
  const filteredProducts = useMemo(() => {
    const query = normalizePosSearch(deferredSearchTerm);
    const queryWords = query ? query.split(/\s+/).filter(Boolean) : [];
    return productSearchIndex.filter(({ item, searchableText }) => {
      const matchesCategory = selectedCategory === 'All' || getPosCategoryBucket(item) === selectedCategory;
      const productSubcategory = selectedCategory === 'Other' ? (item.subCategory || item.category) : item.subCategory;
      const matchesSubcategory = selectedSubcategory === 'All' || String(productSubcategory || '').trim() === selectedSubcategory;
      const isItemGst = (item.gstRate && item.gstRate > 0) || item.isGst;
      const matchesTax = 
        posTaxFilter === 'all' ||
        (posTaxFilter === 'gst' && isItemGst) ||
        (posTaxFilter === 'non-gst' && !isItemGst);

      if (queryWords.length) return queryWords.every(word => searchableText.includes(word));
      return matchesCategory && matchesSubcategory && matchesTax;
    });
  }, [productSearchIndex, selectedCategory, selectedSubcategory, posTaxFilter, deferredSearchTerm]);

  useEffect(() => {
    setCatalogLimit(48);
  }, [selectedCategory, selectedSubcategory, posTaxFilter, deferredSearchTerm]);

  const visibleProducts = useMemo(
    () => filteredProducts.slice(0, catalogLimit),
    [filteredProducts, catalogLimit]
  );

  const getTrackedUnits = (product) => {
    const productImeis = normalizeTrackedIdentifiers(product.imeis);
    const productSerials = normalizeTrackedIdentifiers(product.serialNumbers);
    const isMobile = isMobileStockCategory(product.category);
    if (Array.isArray(product.units) && product.units.length > 0) {
      const units = product.units.map((unit, index) => {
        const imei1 = unit.imei1 || (isMobile ? productImeis[index] || '' : '');
        const imei2 = unit.imei2 || '';
        const serialNumber = unit.serialNumber || (!isMobile ? productSerials[index] || '' : '');
        return {
        id: imei1 || imei2 || serialNumber || unit.barcode || unit.id || unit.unitId || '',
        imei: imei1 || imei2,
        imei1,
        imei2,
        serialNumber,
        barcode: unit.barcode || '',
        supplierId: unit.supplierId || '',
        supplierName: unit.supplierName || '',
        supplierBillId: unit.supplierBillId || '',
        purchaseCost: unit.purchaseCost,
        purchaseCostEntered: unit.purchaseCostEntered,
        purchaseCostIncludesGst: unit.purchaseCostIncludesGst,
        purchaseGstRate: unit.purchaseGstRate,
        inputTaxCreditClaimed: unit.inputTaxCreditClaimed,
        unitRecord: { ...unit, ...(imei1 ? { imei1 } : {}), ...(imei2 ? { imei2 } : {}), ...(serialNumber ? { serialNumber } : {}) }
      };}).filter(unit => unit.id);
      // Legacy inventory can have identifiers on the product record without
      // a matching per-unit row. Preserve those so POS selection and invoices
      // still carry the actual serial/IMEI instead of only an internal barcode.
      const knownIdentifiers = new Set(units.flatMap(unit => [unit.imei1, unit.imei2, unit.serialNumber].filter(Boolean).map(String)));
      const legacyIdentifiers = isMobile ? productImeis : productSerials;
      legacyIdentifiers.forEach(identifier => {
        if (knownIdentifiers.has(String(identifier)) || units.length >= Number(product.stock || Infinity)) return;
        knownIdentifiers.add(String(identifier));
        units.push({
          id: String(identifier), imei: isMobile ? String(identifier) : '',
          imei1: isMobile ? String(identifier) : '', imei2: '',
          serialNumber: isMobile ? '' : String(identifier), barcode: '',
          supplierId: '', supplierName: '', supplierBillId: '', unitRecord: null
        });
      });
      return units;
    }
    return [...new Set([...productSerials, ...productImeis])].map(identifier => ({
      id: identifier,
      imei: productImeis.includes(identifier) ? identifier : '',
      imei1: productImeis.includes(identifier) ? identifier : '',
      imei2: '',
      serialNumber: productSerials.includes(identifier) ? identifier : '',
      barcode: (product.barcodes || []).includes(identifier) ? identifier : '',
      unitRecord: null
    }));
  };

  const getCartCostBreakdown = item => getSupplierUnitCostBreakdown({
    units: item.allTrackedUnits || [],
    selectedUnitIds: item.selectedUnitIds || [],
    quantity: item.qty,
    fallbackUnitCost: item.buyPrice,
    fallbackTaxableUnitCost: item.buyCostBase !== undefined && item.buyCostBase !== null
      ? item.buyCostBase
      : (item.buyPriceIncludesGst !== undefined
        ? getPurchaseCostBreakdown(item.buyPrice, item.purchaseGstRate ?? item.gstRate, item.buyPriceIncludesGst !== false).taxable
        : null),
    fallbackGstRate: item.purchaseGstRate ?? item.gstRate,
    fallbackInputTaxCreditClaimed: item.inputTaxCreditClaimed === true,
    supplierId: item.supplierId,
    supplierName: item.supplierName
  });

  // Add product to cart
  const addToCart = (product, specificImei = null, requestedQty = 1, specificUnitId = null) => {
    const quantity = Math.max(1, Math.floor(Number(requestedQty) || 1));
    const trackedUnits = getTrackedUnits(product);
    if (product.stock <= 0) {
      alert(`"${product.name}" is currently out of stock!`);
      return false;
    }
    const currentLine = cart.find(item => item.id === product.id);
    if (specificUnitId && currentLine?.selectedUnitIds?.includes(specificUnitId)) {
      setScanNotification(`⚠️ This unit was already scanned: ${product.name}.`);
      setTimeout(() => setScanNotification(''), 2500);
      return false;
    }
    if ((currentLine?.qty || 0) + quantity > product.stock) {
      setScanNotification(`⚠️ Only ${product.stock} ${product.name} unit(s) are in stock.`);
      setTimeout(() => setScanNotification(''), 2500);
      return false;
    }
    if (trackedUnits.length > 0) {
      const availableUnits = trackedUnits.filter(unit => !currentLine?.selectedUnitIds?.includes(unit.id));
      const requestedUnits = specificUnitId
        ? trackedUnits.some(unit => unit.id === specificUnitId && !currentLine?.selectedUnitIds?.includes(unit.id)) ? 1 : 0
        : availableUnits.length;
      if (requestedUnits < quantity) {
        setScanNotification(`⚠️ No additional individually identified ${product.name} unit is available.`);
        setTimeout(() => setScanNotification(''), 2500);
        return false;
      }
    }

    setCart(prev => {
      const existing = prev.find(item => item.id === product.id);
      const hasTrackedUnits = trackedUnits.length > 0;
      if (existing) {
        if (specificUnitId && existing.selectedUnitIds?.includes(specificUnitId)) {
          alert('This exact IMEI/unit is already in the bill. Scan a different unit.');
          return prev;
        }
        if (existing.qty + quantity > product.stock) {
          alert(`Cannot add more than available stock (${product.stock} pcs).`);
          return prev;
        }
        
        const availableUnits = hasTrackedUnits
          ? trackedUnits.filter(unit => !existing.selectedUnitIds?.includes(unit.id))
          : [];
        const assignedUnits = specificUnitId
          ? trackedUnits.filter(unit => unit.id === specificUnitId)
          : availableUnits.slice(0, quantity);
        if (hasTrackedUnits && assignedUnits.length < quantity) {
          alert(`Only ${existing.qty + assignedUnits.length} individually identified unit(s) are available to add.`);
          return prev;
        }

        const assignedImeis = assignedUnits.map(unit => unit.imei || unit.serialNumber).filter(Boolean);

        return prev.map(item => {
          if (item.id === product.id) {
            return {
              ...item,
              qty: item.qty + quantity,
              selectedImeis: [...item.selectedImeis, ...assignedImeis],
              selectedUnitIds: [...(item.selectedUnitIds || []), ...assignedUnits.map(unit => unit.id)]
            };
          }
          return item;
        });
      } else {
        if (quantity > product.stock) {
          alert(`Cannot add more than available stock (${product.stock} pcs).`);
          return prev;
        }
        const initialUnits = specificUnitId
          ? trackedUnits.filter(unit => unit.id === specificUnitId)
          : (hasTrackedUnits ? trackedUnits.slice(0, quantity) : []);
        if (hasTrackedUnits && initialUnits.length < quantity) {
          alert(`Only ${initialUnits.length} individually identified unit(s) are available to add.`);
          return prev;
        }
        const initialImeis = specificImei
          ? [specificImei]
          : initialUnits.map(unit => unit.imei || unit.serialNumber).filter(Boolean);
        return [
          ...prev,
          {
            id: product.id,
            name: product.name,
            brand: product.brand,
            category: product.category,
            hsn: product.hsn || '851712',
            rate: product.sellPrice,
            priceIncludesGst: typeof product.sellPriceIncludesGst === 'boolean' ? product.sellPriceIncludesGst : undefined,
            mrp: product.mrp,
            buyPrice: product.buyPrice,
            gstRate: getPosGstRate(product),
            qty: quantity,
            availableStock: product.stock,
            allImeis: [...new Set([...(product.serialNumbers || []), ...(product.imeis || [])])],
            identifierLabel: isMobileStockCategory(product.category) ? 'IMEI' : 'Serial No.',
            selectedImeis: initialImeis,
            allTrackedUnits: trackedUnits,
            selectedUnitIds: initialUnits.map(unit => unit.id),
            supplierId: product.supplierId || '',
            supplierName: product.supplierName || '',
            supplierPurchases: product.supplierPurchases || [],
            color: product.color || '',
            ram: product.ram || '',
            storage: product.storage || '',
            warranty: product.warranty || '',
            termsAndConditions: normalizeProductTerms(product.termsAndConditions || product.terms),
            warrantyIncluded: false,
          }
        ];
      }
    });
    return true;
  };

  const handleProcessBarcodeScan = (scannedCode) => {
    const clean = scannedCode.trim().toLowerCase();
    const exactMatch = findProductFromScan(scannedCode, inventory);

    if (exactMatch) {
      if (exactMatch.stock <= 0) {
        playDeviceBeep('error');
        setScanNotification(`⚠️ OUT OF STOCK: "${exactMatch.name}" (${scannedCode})`);
        setTimeout(() => setScanNotification(''), 3500);
        return;
      }
      let matchedUnit = (exactMatch.units || []).find(un =>
        [un.barcode, un.imei1, un.imei2, un.serialNumber].some(value => value && value.trim().toLowerCase() === clean)
      );
      let matchedImei = [...(exactMatch.serialNumbers || []), ...(exactMatch.imeis || [])].find(i => i.trim().toLowerCase() === clean) || null;
      if (!matchedImei && exactMatch.units) {
        if (matchedUnit) matchedImei = matchedUnit.imei1 || matchedUnit.imei2 || matchedUnit.serialNumber;
      }
      const trackedUnitId = matchedUnit
        ? (matchedUnit.imei1 || matchedUnit.imei2 || matchedUnit.serialNumber || matchedUnit.barcode || null)
        : (matchedImei || null);
      const added = addToCart(exactMatch, matchedImei, 1, trackedUnitId);
      if (!added) {
        playDeviceBeep('error');
        return;
      }
      playDeviceBeep('success');
      setScanNotification(`✓ Added 1 × ${exactMatch.name}. Scan each unit; matching scans combine in the bill.`);
      setTimeout(() => setScanNotification(''), 2500);
    } else {
      playDeviceBeep('error');
      const catalogMatch = lookupProductByBarcodeOrImei(scannedCode, inventory);
      if (catalogMatch) {
        setScanNotification(`⚠️ Found: ${catalogMatch.name} [Code: ${scannedCode}] — NOT in store stock! Inward/Add it to inventory first.`);
      } else {
        setScanNotification(`⚠️ Scanned Barcode/IMEI not in inventory: "${scannedCode}"`);
      }
      setTimeout(() => setScanNotification(''), 4500);
    }
  };

  scanHandlerRef.current = handleProcessBarcodeScan;

  // Global Hardware Barcode Scanner Listener for POS Billing Counter
  useEffect(() => {
    const scanner = new HardwareBarcodeScannerEngine({
      soundEnabled: shopConfig?.barcodeScannerBeep !== false,
      onScan: (scannedCode) => {
        scanHandlerRef.current?.(scannedCode);
      }
    });

    scanner.start();
    return () => scanner.stop();
  }, [inventory, shopConfig?.barcodeScannerBeep]);

  // Handle Barcode scanner auto-enter inside manual search box
  const handleSearchKeyDown = (e) => {
    if (e.key === 'Enter') {
      const q = searchTerm.trim().toLowerCase();
      if (q) {
        handleProcessBarcodeScan(searchTerm.trim());
        setSearchTerm('');
      }
    }
  };

  // Auto-add product when sent from Stock & Price Lookup
  useEffect(() => {
    if (quickBillProduct) {
      addToCart(quickBillProduct);
      if (clearQuickBillProduct) {
        clearQuickBillProduct();
      }
    }
  }, [quickBillProduct, clearQuickBillProduct]);

  // Adjust cart quantity
  const updateQty = (id, delta) => {
    setCart(prev => prev.map(item => {
      if (item.id === id) {
        const newQty = item.qty + delta;
        if (newQty <= 0) return null;
        if (newQty > item.availableStock) {
          alert(`Maximum available stock is ${item.availableStock}`);
          return item;
        }
        
        const trackedUnits = item.allTrackedUnits || [];
        let selectedUnitIds = [...(item.selectedUnitIds || [])];
        let updatedImeis = [...item.selectedImeis];
        if (delta > 0 && trackedUnits.length > 0) {
          const nextUnit = trackedUnits.find(unit => !selectedUnitIds.includes(unit.id));
          if (!nextUnit) return item;
          selectedUnitIds.push(nextUnit.id);
          const identifier = nextUnit.imei || nextUnit.serialNumber;
          if (identifier) updatedImeis.push(identifier);
        } else if (delta < 0 && selectedUnitIds.length > 0) {
          const removedId = selectedUnitIds.pop();
          const removedUnit = trackedUnits.find(unit => unit.id === removedId);
          const identifier = removedUnit?.imei || removedUnit?.serialNumber;
          if (identifier) updatedImeis = updatedImeis.filter(imei => imei !== identifier);
        } else if (delta > 0 && item.allImeis.length > 0) {
          const nextAvailable = item.allImeis.find(im => !updatedImeis.includes(im));
          if (!nextAvailable) return item;
          updatedImeis.push(nextAvailable);
        } else if (delta < 0) {
          updatedImeis.pop();
        }

        return { ...item, qty: newQty, selectedImeis: updatedImeis, selectedUnitIds };
      }
      return item;
    }).filter(Boolean));
  };

  // Remove from cart
  const removeFromCart = (id) => {
    setCart(prev => prev.filter(item => item.id !== id));
  };

  // Update selected IMEI for an index
  const updateItemImei = (productId, imeiIndex, newImei) => {
    setCart(prev => prev.map(item => {
      if (item.id === productId) {
        const newImeis = [...item.selectedImeis];
        newImeis[imeiIndex] = newImei;
        return { ...item, selectedImeis: newImeis };
      }
      return item;
    }));
  };

  // Set typed custom IMEI
  const addCustomImeiToItem = (productId, customImei) => {
    if (!customImei.trim()) return;
    setCart(prev => prev.map(item => {
      if (item.id === productId) {
        return {
          ...item,
          allImeis: Array.from(new Set([...item.allImeis, customImei.trim()])),
          selectedImeis: [customImei.trim(), ...item.selectedImeis.slice(1)]
        };
      }
      return item;
    }));
  };

  // Update line rate
  const updateItemRate = (id, newRate) => {
    setCart(prev => prev.map(item => {
      if (item.id === id) {
        return { ...item, rate: parseFloat(newRate) || 0 };
      }
      return item;
    }));
  };

  // Update line item name
  const updateItemName = (id, newName) => {
    setCart(prev => prev.map(item => {
      if (item.id === id) {
        return { ...item, name: newName };
      }
      return item;
    }));
  };

  // Update line item warranty
  const updateItemWarranty = (id, newWarranty) => {
    setCart(prev => prev.map(item => {
      if (item.id === id) {
        return { ...item, warranty: newWarranty };
      }
      return item;
    }));
  };

  const toggleItemWarranty = (id, included) => {
    setCart(prev => prev.map(item => item.id === id
      ? { ...item, warrantyIncluded: included }
      : item));
  };

  const toggleCartProductTerm = (id, term) => {
    setCart(previous => previous.map(item => {
      if (item.id !== id) return item;
      const terms = normalizeProductTerms(item.termsAndConditions);
      return {
        ...item,
        termsAndConditions: terms.includes(term) ? terms.filter(value => value !== term) : [...terms, term],
      };
    }));
  };

  // Add custom / unlisted item to cart
  const handleAddCustomItem = (e) => {
    e.preventDefault();
    if (!customItemName.trim()) {
      alert("Please enter product name.");
      return;
    }
    const price = parseFloat(customItemPrice);
    if (!price || price <= 0) {
      alert("Please enter a valid price.");
      return;
    }
    const qty = parseInt(customItemQty, 10) || 1;
    const buyCost = parseFloat(customItemBuyCost) || 0;

    const newItem = {
      id: `CUSTOM-${Date.now().toString().slice(-4)}`,
      name: customItemName.trim(),
      brand: 'Custom',
      category: 'Accessories & Services',
      hsn: customItemHsn.trim() || '851712',
      rate: price,
      mrp: Math.round(price * 1.1),
      buyPrice: buyCost,
      gstRate: billingType === 'gst' ? 18 : 0,
      qty,
      availableStock: 999,
      allImeis: customItemImei ? [customItemImei.trim()] : [],
      selectedImeis: customItemImei ? [customItemImei.trim()] : [],
      warranty: customItemWarranty.trim(),
      warrantyIncluded: false,
      termsAndConditions: [],
      isCustom: true
    };

    setCart(prev => [...prev, newItem]);
    setCustomItemName('');
    setCustomItemPrice('');
    setCustomItemBuyCost('0');
    setCustomItemQty('1');
    setCustomItemImei('');
    setCustomItemWarranty('');
    setShowAddCustomModal(false);
  };

  // Customer phone auto-detection
  const handleCustomerPhoneInput = (val) => {
    setCustomerPhone(val);
    const clean = val.replace(/\D/g, '');
    if (clean.length >= 4) {
      const match = customers.find(c => c.phone && c.phone.replace(/\D/g, '').includes(clean));
      if (match) {
        setCustomerMatchHint(match);
        if (customerName === 'Counter Customer' || !customerName) {
          setCustomerName(match.name);
          if (match.address) setCustomerAddress(match.address);
          if (match.gstin) setCustomerGstin(match.gstin);
        }
      } else {
        setCustomerMatchHint(null);
      }
    } else {
      setCustomerMatchHint(null);
    }
  };

  // Select customer from list
  const handleSelectCustomer = (c) => {
    setCustomerName(c.name);
    setCustomerPhone(c.phone || '');
    if (c.address) setCustomerAddress(c.address);
    if (c.gstin) setCustomerGstin(c.gstin);
    setCustomerMatchHint(null);
  };

  // Calculations
  const isNonGst = billingType === 'non-gst';
  const saleTotals = useMemo(() => {
    const saleLines = cart.map(item => {
      const linePriceIncludesGst = getPosPriceIncludesGst(item, priceIncludesGst);
      const lineIsGst = getPosIsGst(item);
      return {
        item,
        priceIncludesGst: linePriceIncludesGst,
        isGst: lineIsGst,
        totals: getSalePriceBreakdown(item.rate, item.qty, getPosGstRate(item), linePriceIncludesGst, lineIsGst)
      };
    });
    const undiscountedGross = saleLines.reduce((sum, line) => sum + line.totals.gross, 0);
    const appliedDiscount = Math.min(undiscountedGross, Math.max(0, Number(discount) || 0));
    const discountedTotals = applySaleDiscount(saleLines.map(line => line.totals), appliedDiscount);
    const discountedSaleLines = saleLines.map((line, index) => ({ ...line, totals: discountedTotals[index] }));
    const costByItemId = new Map();
    let totalProfit = 0;
    let totalProfitCostBasis = 0;
    let totalCostCoverage = true;
    for (const line of discountedSaleLines) {
      const item = line.item;
      const cost = getCartCostBreakdown(item);
      costByItemId.set(item.id, cost);
      totalProfit += getGrossSaleProfit(line.totals.gross, cost.profitCostTotal);
      totalProfitCostBasis += cost.profitCostTotal;
      totalCostCoverage &&= Number(item.buyPrice || 0) > 0 || Number(item.buyCostBase || 0) > 0 || (item.allTrackedUnits || []).some(unit =>
        Number(unit.purchaseCost || unit.purchaseCostEntered || unit.unitRecord?.purchaseCost || unit.unitRecord?.purchaseCostEntered || 0) > 0
      );
    }
    const totalTaxable = discountedSaleLines.reduce((sum, line) => sum + line.totals.taxable, 0);
    const gstTaxable = discountedSaleLines.reduce((sum, line) => sum + (line.isGst ? line.totals.taxable : 0), 0);
    const nonGstGross = discountedSaleLines.reduce((sum, line) => sum + (!line.isGst ? line.totals.gross : 0), 0);
    const hasGstItems = saleLines.some(line => line.isGst);
    const hasNonGstItems = saleLines.some(line => !line.isGst);
    const totalGst = discountedSaleLines.reduce((sum, line) => sum + line.totals.gst, 0);
    const grandTotal = discountedSaleLines.reduce((sum, line) => sum + line.totals.gross, 0);
    return {
      saleLines, discountedSaleLines, costByItemId, undiscountedGross, appliedDiscount,
      totalTaxable, gstTaxable, nonGstGross, hasGstItems, hasNonGstItems,
      subtotalBeforeTax: hasGstItems ? gstTaxable : totalTaxable,
      totalGst, grandTotal, totalProfit, totalProfitCostBasis, totalCostCoverage
    };
  }, [cart, priceIncludesGst, discount]);
  const {
    saleLines, discountedSaleLines, costByItemId, undiscountedGross, appliedDiscount,
    totalTaxable, nonGstGross, hasGstItems, hasNonGstItems,
    subtotalBeforeTax, totalGst, grandTotal, totalProfit, totalProfitCostBasis, totalCostCoverage
  } = saleTotals;
  const discountedLineByItemId = useMemo(
    () => new Map(discountedSaleLines.map(line => [line.item.id, line])),
    [discountedSaleLines]
  );

  // EMI auto-calculated loan amount
  const emiLoanAmount = Math.max(0, grandTotal - (Number(emiDownPayment) || 0));

  // Sync monthly EMI calculation when loan amount or tenure changes
  useEffect(() => {
    if (emiTenureMonths > 0) {
      setEmiMonthlyAmount(Math.round(emiLoanAmount / emiTenureMonths));
    }
  }, [emiLoanAmount, emiTenureMonths]);

  // Sync paidAmount default
  useEffect(() => {
    setPaidAmount(grandTotal);
  }, [grandTotal]);

  // Keyboard shortcut for toggling GST billing mode.
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'F8') {
        e.preventDefault();
        setBillingType(prev => prev === 'gst' ? 'non-gst' : 'gst');
        playDeviceBeep('scanner');
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [cart, grandTotal, customerName, customerPhone, customerAddress, isNonGst, shopConfig, invoices.length]);

  // Step 1: Open Payment Verification Modal (NO invoice or stock deduction yet)
  const handleInitiatePayment = (initialMode = paymentMode, sendWhatsApp = false) => {
    if (cart.length === 0) {
      alert("Cart is empty! Add items to cart first.");
      return;
    }
    const def = upiAccountsList.find(a => a.isDefault) || upiAccountsList[0];
    setPaymentMode(initialMode);
    if (def) setSelectedUpiAccountId(def.id);
    setQrDisplayMode('dynamic');
    setCashReceivedAmount(0);
    setSendInvoiceWhatsApp(sendWhatsApp);
    setUpiTxnRef('');
    setUpiVerified(false);
    setCopiedUpi(false);
    setCardAuthCode('');
    setSplitCashAmount(Math.round(grandTotal / 2));
    setSplitUpiAmount(grandTotal - Math.round(grandTotal / 2));
    setSplitUpiTxnRef('');
    setSplitVerified(false);
    setAdvancePaymentAmount('');
    setAdvancePaymentMethod('Cash');
    setAdvancePaymentReference('');
    setAdvancePaymentConfirmed(false);
    setEmiDownPayment(0);
    setEmiDownPaymentMode('Cash');
    setEmiDownPaymentUpiRef('');
    setEmiTenureMonths(6);
    setEmiMonthlyAmount(Math.round(grandTotal / 6));
    setEmiApprovalCode('');
    setEmiVerified(false);
    setShowPaymentVerifyModal(true);
  };

  const applySpinCoupon = async () => {
    const code = spinCouponCode.trim().toUpperCase();
    if (!code) { setSpinCouponStatus('Enter a voucher code.'); return; }
    const billingPhone = customerPhone.replace(/\D/g, '').slice(-10);
    if (billingPhone.length !== 10) { setSpinCouponStatus('Enter the customer mobile number first.'); return; }
    const supabase = getSupabaseClient();
    if (!supabase) { setSpinCouponStatus('Connect the staff account to validate this code.'); return; }
    setSpinCouponStatus('Checking code…');
    const { data, error } = await supabase.from('spin_vouchers')
      .select('code,prize_id,label,detail,kind,value,min_spend,scope,max_discount,expires_at,redeemed_at')
      .eq('code', code).maybeSingle();
    if (error || !data) { setSpinCouponStatus('Code not found. Ask the customer to check it.'); return; }
    const { data: claim, error: claimError } = await supabase.from('spin_customer_claims')
      .select('customer_name,normalized_phone').eq('voucher_code', code).maybeSingle();
    if (claimError || !claim) { setSpinCouponStatus('This code has not been unlocked by a customer.'); return; }
    if (claim.normalized_phone !== billingPhone) { setSpinCouponStatus('This code belongs to a different mobile number.'); return; }
    if (data.redeemed_at) { setSpinCouponStatus('This code has already been used.'); return; }
    if (Date.parse(data.expires_at) <= Date.now()) { setSpinCouponStatus('This code has expired.'); return; }
    const eligible = cart.filter(item => {
      const category = normalizeProductCategory(item.category).toLowerCase();
      if (data.scope === 'all') return true;
      if (data.scope === 'accessories') return /accessor/.test(category);
      if (data.scope === 'appliances') return /appliance/.test(category);
      if (data.scope === 'mobiles') return /mobile|phone|tablet/.test(category);
      return false;
    });
    if (eligible.length !== cart.length) { setSpinCouponStatus('This code applies only when the bill contains eligible items.'); return; }
    const eligibleSubtotal = eligible.reduce((sum, item) => sum + Number(item.rate || 0) * Number(item.qty || 0), 0);
    if (eligibleSubtotal < Number(data.min_spend || 0)) { setSpinCouponStatus(`This offer needs at least ₹${Number(data.min_spend).toLocaleString('en-IN')} in eligible items.`); return; }
    const calculated = data.kind === 'percent' ? Math.round(eligibleSubtotal * Number(data.value || 0) / 100) : Number(data.value || 0);
    const couponDiscount = Math.min(eligibleSubtotal, Number(data.max_discount || calculated), calculated);
    if (!couponDiscount) { setSpinCouponStatus('This code does not apply to the current bill.'); return; }
    setSpinCoupon(data);
    setDiscount(couponDiscount);
    setSpinCouponStatus(`${data.label} applied · ₹${couponDiscount.toLocaleString('en-IN')} off`);
  };

  // Step 2: Finalize Sale ONLY AFTER Payment is Confirmed
  const handleConfirmAndGenerateInvoice = async () => {
    if (finalizingSaleRef.current) return;
    const cashReceived = paymentMode === 'Cash' ? (Number(cashReceivedAmount) || 0) : 0;
    if (paymentMode === 'UPI' && (!upiTxnRef.trim() || !upiVerified)) {
      alert('Enter the UPI UTR / transaction ID and verify that payment was received before completing this sale.');
      return;
    }
    if (paymentMode === 'Cash' && cashReceived < grandTotal) {
      alert('Enter the cash received. The amount must cover the total due.');
      return;
    }
    if (paymentMode === 'EMI' && (!emiApprovalCode.trim() || !emiVerified || (emiDownPaymentMode === 'UPI' && Number(emiDownPayment) > 0 && !emiDownPaymentUpiRef.trim()))) {
      alert('Enter the EMI approval / transaction ID and confirm finance approval. If the down payment was by UPI, enter its UTR too.');
      return;
    }
    if (paymentMode === 'Split' && (!splitVerified || (Number(splitUpiAmount) > 0 && !splitUpiTxnRef.trim()))) {
      alert('Verify both payment portions and enter the UPI UTR / transaction ID before completing the sale.');
      return;
    }
    if (paymentMode === 'Card' && !cardAuthCode.trim()) {
      alert('Enter the card terminal approval / transaction ID before completing the sale.');
      return;
    }
    if (paymentMode === 'Advance') {
      const amount = Number(advancePaymentAmount);
      if (!Number.isFinite(amount) || amount <= 0 || amount >= grandTotal) {
        alert(`Enter an advance greater than ₹0 and less than the bill total of ₹${grandTotal.toLocaleString()}.`);
        return;
      }
      if (!advancePaymentConfirmed) {
        alert('Confirm that the advance payment has been received before completing the sale.');
        return;
      }
      if (advancePaymentMethod !== 'Cash' && !advancePaymentReference.trim()) {
        alert(`Enter the ${advancePaymentMethod} transaction or approval reference.`);
        return;
      }
    }
    const currentProductsById = inventoryById;
    const stockChanged = cart.find(cartItem => {
      const currentProduct = currentProductsById.get(cartItem.id);
      return !currentProduct || Number(currentProduct.stock) < Number(cartItem.qty);
    });
    if (stockChanged) {
      const liveStock = Number(currentProductsById.get(stockChanged.id)?.stock || 0);
      alert(`Sale not completed: ${stockChanged.name} has only ${liveStock} unit(s) in stock now. Update the bill quantity and try again.`);
      return;
    }
    const unavailableTrackedItem = cart.find(cartItem => {
      if (cartItem.isCustom) return false;
      const product = currentProductsById.get(cartItem.id);
      if (!product) return false;
      const availableCodes = new Set([
        ...(product.imeis || []),
        ...(product.serialNumbers || []),
        ...(product.units || []).flatMap(unit => [unit.id, unit.imei1, unit.imei2, unit.serialNumber, unit.barcode])
      ].filter(Boolean).map(String));
      if (!availableCodes.size) return false;
      const selectedCodes = new Set([
        ...(cartItem.selectedImeis || []),
        ...(cartItem.selectedUnitIds || [])
      ].filter(Boolean).map(String));
      return [...selectedCodes].some(code => !availableCodes.has(code));
    });
    if (unavailableTrackedItem) {
      alert(`Sale not completed: one of the selected IMEIs or serial numbers for ${unavailableTrackedItem.name} is no longer available. Remove it from the bill and scan/select an available unit again.`);
      return;
    }
    if (spinCoupon) {
      const supabase = getSupabaseClient();
      if (!supabase) { alert('Could not validate the voucher. Connect the staff account before completing this sale.'); return; }
      const invoiceRef = getNextInvoiceNumber(invoices, hasGstItems ? 'ALZ-INV' : 'ALZ-EST', 82);
      const { data: redemption, error: redeemError } = await supabase.rpc('redeem_spin_voucher', { p_code: spinCoupon.code, p_invoice_no: invoiceRef, p_customer_phone: customerPhone });
      if (redeemError || !redemption?.valid) {
        setSpinCoupon(null);
        setDiscount(0);
        setSpinCouponStatus(redemption?.reason || 'Voucher was already used or expired.');
        alert(redemption?.reason || 'This voucher could not be redeemed. Review the bill and try again.');
        return;
      }
    }
    finalizingSaleRef.current = true;
    const today = getLocalDateString();

    // Compute GST breakdowns
    const cgstTotal = isInterstate ? 0 : (totalGst / 2);
    const sgstTotal = isInterstate ? 0 : (totalGst / 2);
    const igstTotal = isInterstate ? totalGst : 0;

    const isEmi = paymentMode === 'EMI';
    const isSplit = paymentMode === 'Split';
    const isAdvance = paymentMode === 'Advance';

    let actualPaid = 0;
    let khataDue = 0;
    let effectivePaymentMode = paymentMode;

    if (paymentMode === 'Khata') {
      actualPaid = 0;
      khataDue = grandTotal;
      effectivePaymentMode = 'Khata';
    } else if (isEmi) {
      actualPaid = Number(emiDownPayment) || 0;
      khataDue = 0; // Balance is funded by loan partner
      const activeFinancier = emiFinancier === 'Other' ? (customFinancier.trim() || 'Third-Party Finance') : emiFinancier;
      effectivePaymentMode = `EMI (${activeFinancier})`;
    } else if (isSplit) {
      actualPaid = (Number(splitCashAmount) || 0) + (Number(splitUpiAmount) || 0);
      khataDue = Math.max(0, grandTotal - actualPaid);
      effectivePaymentMode = 'Split (Cash + UPI)';
    } else if (isAdvance) {
      actualPaid = Number(advancePaymentAmount) || 0;
      khataDue = Math.max(0, grandTotal - actualPaid);
      effectivePaymentMode = `Advance (${advancePaymentMethod})`;
    } else {
      actualPaid = Number(paidAmount);
      khataDue = Math.max(0, grandTotal - actualPaid);
    }

    const emiDetails = isEmi ? {
      isEmi: true,
      financier: emiFinancier === 'Other' ? (customFinancier.trim() || 'Third-Party Finance') : emiFinancier,
      downPayment: Number(emiDownPayment) || 0,
      downPaymentMode: emiDownPaymentMode,
      downPaymentRef: emiDownPaymentMode === 'UPI' ? emiDownPaymentUpiRef : 'CASH',
      loanAmount: emiLoanAmount,
      tenureMonths: Number(emiTenureMonths) || 1,
      monthlyEmi: Number(emiMonthlyAmount) || Math.round(emiLoanAmount / (Number(emiTenureMonths) || 1)),
      approvalCode: emiApprovalCode.trim(),
      customerAadhaar: emiCustomerAadhaar.trim()
    } : null;

    const splitDetails = isSplit ? {
      cashAmount: Number(splitCashAmount) || 0,
      upiAmount: Number(splitUpiAmount) || 0,
      upiRef: splitUpiTxnRef.trim()
    } : null;

    const newInvoice = {
      date: today,
      subtotalBeforeDiscount: undiscountedGross,
      isNonGst: false,
      priceIncludesGst: saleLines.every(line => line.priceIncludesGst),
      invoiceType: 'GST Tax Invoice',
      customerName: customerName.trim() || 'Counter Customer',
      customerPhone: customerPhone.trim(),
      customerAddress: customerAddress.trim() || 'Bodhan, Telangana',
      customerGstin: customerGstin.trim(),
      paymentMode: effectivePaymentMode,
      paymentStatus: paymentMode === 'Khata' ? 'KHATA_DUE' : (isEmi ? 'EMI_SANCTIONED' : (isAdvance ? 'PARTIAL' : 'PAID')),
      paymentConfirmedAt: new Date().toISOString(),
      paymentRef: paymentMode === 'UPI' ? upiTxnRef.trim() : (isEmi ? emiApprovalCode.trim() : (isSplit ? splitUpiTxnRef.trim() : (paymentMode === 'Card' ? cardAuthCode.trim() : ''))),
      emiDetails,
      splitDetails,
      cashTendered: paymentMode === 'Cash' ? cashReceived : null,
      cashDenominations: null,
      changeReturned: paymentMode === 'Cash' ? Math.max(0, cashReceived - grandTotal) : 0,
      advancePaid: isAdvance ? actualPaid : 0,
      balanceDue: khataDue,
      payments: isAdvance ? [{ id: `PAY-${Date.now()}`, date: new Date().toISOString(), amount: actualPaid, mode: advancePaymentMethod, reference: advancePaymentReference.trim() }] : [],
      hidePaymentQr: true,
      notes: invoiceNotes.trim(),
      items: cart.map(item => {
        const line = discountedLineByItemId.get(item.id);
        const linePriceIncludesGst = line?.priceIncludesGst ?? getPosPriceIncludesGst(item, priceIncludesGst);
        const itemIsGst = getPosIsGst(item);
        const tax = line?.totals || getSalePriceBreakdown(item.rate, item.qty, getPosGstRate(item), linePriceIncludesGst, itemIsGst);
        const cost = costByItemId.get(item.id) || getCartCostBreakdown(item);
        return ({
        id: item.id,
        name: item.name,
        category: item.category,
        hsn: item.hsn,
        qty: item.qty,
        // Keep the exact sold unit identifiers on the invoice. selectedImeis
        // only contains phone IMEIs; serial-tracked appliances arrive in the
        // sold-unit cost records instead.
        imeis: [...new Set([
          ...(item.selectedImeis || []),
          ...(cost.soldUnitRecords || []).flatMap(unit => [unit.imei1, unit.imei2, unit.imei, unit.serialNumber])
        ].map(value => String(value || '').trim()).filter(Boolean))],
        rate: item.rate,
        priceIncludesGst: linePriceIncludesGst,
        buyPrice: cost.averageUnitCost,
        costOfGoods: cost.totalCost,
        purchaseGstRate: item.purchaseGstRate ?? item.gstRate ?? 0,
        inputTaxCreditClaimed: item.inputTaxCreditClaimed === true,
        profitCostPerUnit: cost.averageProfitCost,
        profitCostOfGoods: cost.profitCostTotal,
        unattributedSupplierQuantity: cost.unattributedQuantity,
        soldUnitRecords: cost.soldUnitRecords,
        gstRate: itemIsGst ? getPosGstRate(item) : 0,
        isGst: itemIsGst,
        taxable: tax.taxable,
        gstAmount: tax.gst,
        total: tax.gross,
        profit: getGrossSaleProfit(tax.gross, cost.profitCostTotal),
        warranty: item.warrantyIncluded ? (item.warranty || '').trim() : '',
        termsAndConditions: normalizeProductTerms(item.termsAndConditions),
        supplierAllocations: cost.supplierAllocations,
        rack: item.rack || 'R-01',
        bin: item.bin || 'B-01'
        });
      }),
      taxableAmount: totalTaxable,
      cgstTotal,
      sgstTotal,
      igstTotal,
      discount: appliedDiscount,
      spinVoucherCode: spinCoupon?.code || '',
      spinVoucherLabel: spinCoupon?.label || '',
      discountIncludedInTaxBreakdown: true,
      grandTotal,
      paidAmount: actualPaid,
      khataDue,
      totalProfit,
      isInterstate,
    };

    // Keep one checkout/payment, but issue separate GST and Non-GST documents.
    const taxGroups = splitSaleLinesByTaxClass(newInvoice.items);
    const invoiceGroups = [
      { isNonGst: false, items: taxGroups.gst },
      { isNonGst: true, items: taxGroups.nonGst }
    ].filter(group => group.items.length);
    let allocatedPaid = 0;
    const completed = invoiceGroups.map((group, groupIndex) => {
      const itemIds = new Set(group.items.map(item => item.id));
      const groupLines = discountedSaleLines.filter(line => itemIds.has(line.item.id));
      const groupGross = groupLines.reduce((sum, line) => sum + line.totals.gross, 0);
      const groupOriginal = saleLines.filter(line => itemIds.has(line.item.id)).reduce((sum, line) => sum + line.totals.gross, 0);
      const groupTaxable = groupLines.reduce((sum, line) => sum + line.totals.taxable, 0);
      const groupGst = groupLines.reduce((sum, line) => sum + line.totals.gst, 0);
      const share = grandTotal > 0 ? groupGross / grandTotal : 0;
      const invoiceNo = getNextInvoiceNumber(invoices, group.isNonGst ? 'ALZ-EST' : 'ALZ-INV', 82);
      const groupPaid = Math.min(groupGross, groupIndex === invoiceGroups.length - 1
        ? Math.max(0, Math.round((actualPaid - allocatedPaid) * 100) / 100)
        : Math.round(actualPaid * share * 100) / 100);
      allocatedPaid += groupPaid;
      // EMI balance is financed by the lender, so it is not customer Khata.
      const settlement = getInvoiceSettlement({ total: groupGross, paid: groupPaid, financed: isEmi });
      const groupPaidAmount = settlement.paidAmount;
      const groupDue = settlement.balanceDue;
      const groupItems = group.items.map(item => {
        const line = groupLines.find(entry => entry.item.id === item.id);
        return { ...item, gstRate: group.isNonGst ? 0 : item.gstRate, taxable: line?.totals.taxable || 0, gstAmount: group.isNonGst ? 0 : (line?.totals.gst || 0), total: line?.totals.gross || 0 };
      });
      return {
        ...newInvoice,
        invoiceNo,
        isNonGst: group.isNonGst,
        invoiceType: group.isNonGst ? 'Cash Memo' : 'GST Tax Invoice',
        customerGstin: group.isNonGst ? '' : newInvoice.customerGstin,
        priceIncludesGst: !group.isNonGst && groupLines.every(line => line.priceIncludesGst),
        items: groupItems,
        subtotalBeforeDiscount: groupOriginal,
        discount: Math.max(0, groupOriginal - groupGross),
        taxableAmount: groupTaxable,
        cgstTotal: group.isNonGst || isInterstate ? 0 : groupGst / 2,
        sgstTotal: group.isNonGst || isInterstate ? 0 : groupGst / 2,
        igstTotal: group.isNonGst || !isInterstate ? 0 : groupGst,
        grandTotal: groupGross,
        paidAmount: groupPaidAmount,
        khataDue: groupDue,
        balanceDue: groupDue,
        paymentStatus: settlement.paymentStatus,
        cashTendered: paymentMode === 'Cash' ? groupGross + Math.max(0, cashReceived - grandTotal) * share : null,
        changeReturned: paymentMode === 'Cash' ? Math.max(0, cashReceived - grandTotal) * share : 0,
        advancePaid: isAdvance ? groupPaid : 0,
        payments: isAdvance ? [{ id: `PAY-${Date.now()}-${group.isNonGst ? 'N' : 'G'}`, date: new Date().toISOString(), amount: groupPaid, mode: advancePaymentMethod, reference: advancePaymentReference.trim() }] : [],
        emiDetails: isEmi ? { ...emiDetails, downPayment: groupPaid, loanAmount: Math.max(0, groupGross - groupPaid), monthlyEmi: Math.round(Math.max(0, groupGross - groupPaid) / (Number(emiTenureMonths) || 1)) } : null,
        splitDetails: isSplit ? { ...splitDetails, cashAmount: Number(splitCashAmount) * share, upiAmount: Number(splitUpiAmount) * share } : null,
        totalProfit: groupItems.reduce((sum, item) => sum + Number(item.profit || 0), 0),
      };
    });

    // Deduct stock and remove sold IMEIs (skip custom items)
    const cartById = new Map(cart.filter(item => !item.isCustom).map(item => [item.id, item]));
    setInventory(prev => prev.map(invItem => {
      const cartItem = cartById.get(invItem.id);
      if (cartItem) {
        const selectedUnitIds = new Set((cartItem.selectedUnitIds || []).map(String));
        const selectedImeis = new Set((cartItem.selectedImeis || []).map(String));
        const removedUnitImeis = (invItem.units || [])
          .filter(unit => selectedUnitIds.has(String(unit.imei1 || unit.imei2 || unit.serialNumber || unit.barcode || '')))
          .flatMap(unit => [unit.imei1, unit.imei2, unit.serialNumber].filter(Boolean));
        const remainingImeis = (invItem.imeis || []).filter(
          im => !selectedImeis.has(String(im)) &&
            !selectedUnitIds.has(String(im)) &&
            !removedUnitImeis.includes(im)
        );
        const remainingUnits = (invItem.units || []).filter(
          u => !selectedUnitIds.has(String(u.imei1 || '')) &&
            !selectedUnitIds.has(String(u.imei2 || '')) &&
            !selectedUnitIds.has(String(u.serialNumber || '')) &&
            !selectedUnitIds.has(String(u.barcode || '')) &&
            !selectedImeis.has(String(u.imei1 || '')) &&
            !selectedImeis.has(String(u.imei2 || '')) &&
            !selectedImeis.has(String(u.serialNumber || ''))
        );
        const remainingSerialNumbers = (invItem.serialNumbers || []).filter(serial => !selectedImeis.has(String(serial)));
        return {
          ...invItem,
          stock: Number(invItem.stock || 0) - Number(cartItem.qty || 0),
          imeis: remainingImeis,
          serialNumbers: remainingSerialNumbers,
          units: remainingUnits.length > 0 ? remainingUnits : (invItem.units ? [] : undefined)
        };
      }
      return invItem;
    }));

    // Update Customer CRM with normalized phone matching and numeric ledger totals.
    const customerPhoneDigits = customerPhone.trim().replace(/\D/g, '').slice(-10);
    if (customerPhoneDigits.length === 10) {
      const saleTotal = Number.isFinite(Number(grandTotal)) ? Number(grandTotal) : 0;
      const saleDue = Number.isFinite(Number(khataDue)) ? Number(khataDue) : 0;
      setCustomers(prev => {
        const matchesPhone = customer => String(customer.phone || customer.mobile || '').replace(/\D/g, '').slice(-10) === customerPhoneDigits;
        const exists = prev.find(matchesPhone);
        if (exists) {
          const currentSpent = Number(exists.totalSpent);
          const currentBalanceDue = Number(exists.balanceDue);
          return prev.map(customer => customer === exists ? {
            ...customer,
            totalSpent: (Number.isFinite(currentSpent) ? currentSpent : 0) + saleTotal,
            balanceDue: (Number.isFinite(currentBalanceDue) ? currentBalanceDue : 0) + saleDue,
          } : customer);
        }
        return [
          ...prev,
          {
            id: `CUST-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            name: customerName.trim() || 'Customer',
            phone: customerPhone.trim(),
            address: customerAddress.trim() || 'Bodhan',
            gstin: customerGstin.trim(),
            totalSpent: saleTotal,
            balanceDue: saleDue,
          }
        ];
      });
    }

    // Save final verified invoice
    setInvoices(prev => [...completed, ...prev]);
    setCompletedInvoices(completed);
    setCompletedInvoice(completed[0] || null);

    if (completed.length === 1 && (sendInvoiceWhatsApp || (customerPhone && customerPhone.length >= 10))) {
      openWhatsAppInvoice(completed[0], shopConfig);
    }

    // Close payment modal and open final print modal
    setShowPaymentVerifyModal(false);
    setShowCheckoutModal(true);

    try {
      playDeviceBeep('cash');
      confetti({ particleCount: 75, spread: 70, origin: { y: 0.6 } });
    } catch (e) {}

    // Auto-Print invoice based on shopConfig default printer preference
    if (shopConfig?.autoPrintOnCheckout) {
      const mode = shopConfig.defaultPrinter === 'normal-a4' ? 'a4' : (shopConfig.defaultPrinter === 'thermal-58mm' ? 'thermal-58' : 'thermal');
      completed.forEach(invoice => onPrintInvoice(invoice, mode));
    }

    // Reset cart & notes
    setCart([]);
    setDiscount(0);
    setInvoiceNotes('');
  };

  // =========================================================================
  // EDIT INVOICE (EXISTING / PAST INVOICES)
  // =========================================================================
  const handleOpenEditInvoice = (inv) => {
    // Clone invoice to edit
    setInvoiceToEdit(JSON.parse(JSON.stringify(inv)));
    setEditingInvoiceModal(true);
  };

  const handleSaveInvoiceEdit = (reprintFormat = null) => {
    if (!invoiceToEdit) return;

    // Recalculate totals for edited invoice
    const isNonGstInv = invoiceToEdit.isNonGst;
    const disc = Number(invoiceToEdit.discount) || 0;
    const itemBreakdowns = invoiceToEdit.items.map(item => getSalePriceBreakdown(
      item.rate,
      item.qty,
      getPosGstRate(item),
      typeof item.priceIncludesGst === 'boolean' ? item.priceIncludesGst : invoiceToEdit.priceIncludesGst !== false,
      !isNonGstInv
    ));
    const undiscountedGross = itemBreakdowns.reduce((sum, breakdown) => sum + breakdown.gross, 0);
    const appliedDiscount = Math.min(undiscountedGross, Math.max(0, disc));
    const discountedBreakdowns = applySaleDiscount(itemBreakdowns, appliedDiscount);
    const taxable = discountedBreakdowns.reduce((sum, breakdown) => sum + breakdown.taxable, 0);
    const gst = discountedBreakdowns.reduce((sum, breakdown) => sum + breakdown.gst, 0);
    const grand = discountedBreakdowns.reduce((sum, breakdown) => sum + breakdown.gross, 0);
    const cgst = isNonGstInv || invoiceToEdit.isInterstate ? 0 : gst / 2;
    const sgst = isNonGstInv || invoiceToEdit.isInterstate ? 0 : gst / 2;

    const isEmiInvoice = Boolean(invoiceToEdit.emiDetails || String(invoiceToEdit.paymentMode || '').startsWith('EMI'));
    const previouslyPaid = Number(invoiceToEdit.paidAmount ?? (invoiceToEdit.paymentMode === 'Khata' ? 0 : invoiceToEdit.grandTotal)) || 0;
    if (previouslyPaid > grand) {
      alert(`The corrected bill total ₹${grand.toLocaleString()} is below the recorded payment ₹${previouslyPaid.toLocaleString()}. Record a refund or payment adjustment before saving this lower total.`);
      return;
    }
    const paid = previouslyPaid;
    const khata = isEmiInvoice ? 0 : Math.max(0, grand - paid);

    const updatedInvoice = {
      ...invoiceToEdit,
      items: invoiceToEdit.items.map((it, index) => ({
        ...it,
        total: discountedBreakdowns[index].gross,
        taxable: discountedBreakdowns[index].taxable,
        gstAmount: discountedBreakdowns[index].gst,
        profit: null
      })),
      taxableAmount: taxable,
      cgstTotal: cgst,
      sgstTotal: sgst,
      igstTotal: invoiceToEdit.isInterstate ? gst : 0,
      discount: appliedDiscount,
      discountIncludedInTaxBreakdown: true,
      grandTotal: grand,
      paidAmount: paid,
      balanceDue: khata,
      khataDue: khata,
      paymentStatus: isEmiInvoice ? 'EMI_SANCTIONED' : (khata > 0 ? 'PARTIAL' : 'PAID'),
      totalProfit: null
    };
    updatedInvoice.subtotalBeforeDiscount = itemBreakdowns.reduce((sum, breakdown) => sum + breakdown.gross, 0);
    const updatedProfitSummary = getInvoiceProfitSummary(updatedInvoice);
    updatedInvoice.items = updatedInvoice.items.map((item, index) => ({ ...item, profit: updatedProfitSummary.lines[index]?.profit ?? null }));
    updatedInvoice.totalProfit = updatedProfitSummary.profit;

    const previousInvoice = invoices.find(inv => inv.invoiceNo === updatedInvoice.invoiceNo) || invoiceToEdit;
    if (hasInvoiceStockChanges(previousInvoice, updatedInvoice)) {
      alert('Quantity and IMEI/serial corrections must be processed through Returns & Replacements so inventory and supplier batch records stay accurate. No invoice changes were saved.');
      return;
    }
    setCustomers(prev => reconcileCustomerAfterInvoiceEdit(prev, previousInvoice, updatedInvoice));

    // Update in invoices
    setInvoices(prev => prev.map(inv => inv.invoiceNo === updatedInvoice.invoiceNo ? updatedInvoice : inv));
    
    // If completedInvoice is currently showing this invoice, update it too
    if (completedInvoice && completedInvoice.invoiceNo === updatedInvoice.invoiceNo) {
      setCompletedInvoice(updatedInvoice);
      setCompletedInvoices(prev => prev.map(invoice => invoice.invoiceNo === updatedInvoice.invoiceNo ? updatedInvoice : invoice));
    }

    setEditingInvoiceModal(false);
    setInvoiceToEdit(null);

    alert(`Invoice ${updatedInvoice.invoiceNo} successfully updated!`);

    if (reprintFormat) {
      onPrintInvoice(updatedInvoice, reprintFormat);
    }
  };

  // Filter past invoices
  const filteredInvoices = useMemo(() => {
    const q = invoiceSearchTerm.toLowerCase().trim();
    if (!q) return invoices;
    return invoices.filter(inv => 
      inv.invoiceNo?.toLowerCase().includes(q) ||
      inv.customerName?.toLowerCase().includes(q) ||
      inv.customerPhone?.includes(q) ||
      inv.date?.includes(q) ||
      (inv.items && inv.items.some(it => it.name?.toLowerCase().includes(q) || it.imeis?.some(im => im.includes(q))))
    );
  }, [invoices, invoiceSearchTerm]);

  return (
    <div className="app-module-container">
      
      {/* Top Header & Sub-Navigation */}
      <div style={{
        background: 'var(--surface-primary)',
        padding: '0.65rem 1rem',
        borderRadius: '12px',
        border: '1px solid var(--border-color)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexWrap: 'wrap',
        gap: '0.75rem',
        boxShadow: '0 2px 10px rgba(0,0,0,0.04)'
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
          <div style={{
            width: '34px',
            height: '34px',
            borderRadius: '8px',
            background: 'linear-gradient(135deg, #0C5B43 0%, #152620 100%)',
            color: '#A9BC5C',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            boxShadow: '0 0 10px rgba(169, 188, 92, 0.25)'
          }}>
            <ShoppingCart size={18} />
          </div>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
              <h2 style={{ fontSize: '1.05rem', fontWeight: 900, margin: 0, fontFamily: 'var(--font-heading)', letterSpacing: '0.02em' }}>
                POS BILLING COUNTER
              </h2>
              <span className="mono-tag" style={{ background: 'var(--status-green-bg)', color: 'var(--status-green)', fontWeight: 800, fontSize: '0.62rem' }}>
                TERMINAL #01
              </span>
            </div>
          </div>
        </div>

        {/* View Switcher: POS Register vs Past Invoices */}
        <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
          <button
            onClick={() => setActivePosTab('register')}
            className={`hud-pill ${activePosTab === 'register' ? 'active' : ''}`}
            style={{ fontSize: '0.78rem', padding: '0.35rem 0.75rem' }}
          >
            <ShoppingCart size={13} />
            <span>COUNTER ({cart.length})</span>
          </button>

          {role === 'admin' && (
            <button
              onClick={() => setActivePosTab('invoices')}
              className={`hud-pill ${activePosTab === 'invoices' ? 'active' : ''}`}
              style={{ fontSize: '0.78rem', padding: '0.35rem 0.75rem' }}
            >
              <History size={13} />
              <span>INVOICES ({invoices.length})</span>
            </button>
          )}
        </div>
      </div>

      {/* ========================================================================= */}
      {/* 1. ACTIVE BILLING REGISTER COUNTER                                        */}
      {/* ========================================================================= */}
      {activePosTab === 'register' && (
        <div className="pos-register-grid" style={{ marginTop: '0.75rem' }}>
          
          {/* Left: Product Catalog & Fast Search */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', width: '100%', minWidth: 0, boxSizing: 'border-box' }}>
            
            {/* Search & Mode Bar */}
            <div className="hud-card" style={{ padding: '0.75rem', display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
              {/* Live Scanner Banner */}
              {scanNotification && (
                <div style={{
                  padding: '0.45rem 0.85rem',
                  borderRadius: '6px',
                  background: scanNotification.includes('⚠️') ? 'rgba(239, 68, 68, 0.12)' : 'rgba(16, 185, 129, 0.12)',
                  border: `1.5px solid ${scanNotification.includes('⚠️') ? 'var(--status-red)' : 'var(--status-green)'}`,
                  color: scanNotification.includes('⚠️') ? 'var(--status-red)' : 'var(--status-green)',
                  fontSize: '0.8rem',
                  fontWeight: 700,
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.5rem'
                }}>
                  <Barcode size={16} />
                  <span>{scanNotification}</span>
                </div>
              )}

              <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                {/* Search / Scan Box */}
                <div style={{ position: 'relative', flex: '1 1 200px', minWidth: 0 }}>
                  <Search 
                    size={15} 
                    style={{ position: 'absolute', left: '11px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} 
                  />
                  <input
                    ref={searchInputRef}
                    type="text"
                    placeholder="Search model, barcode, or IMEI (Enter to scan)..."
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    onKeyDown={handleSearchKeyDown}
                    className="input-field"
                    style={{
                      width: '100%',
                      paddingLeft: '2.1rem',
                      paddingRight: searchTerm ? '2.1rem' : '0.75rem',
                      height: '36px',
                      fontSize: '0.84rem',
                      borderRadius: '8px',
                      border: '1.5px solid var(--border-color)',
                      background: 'var(--bg-main)'
                    }}
                    autoFocus
                  />
                  {searchTerm && (
                    <button 
                      onClick={() => setSearchTerm('')}
                      style={{ 
                        position: 'absolute', 
                        right: '8px', 
                        top: '50%', 
                        transform: 'translateY(-50%)', 
                        background: 'none',
                        border: 'none',
                        color: 'var(--text-muted)', 
                        cursor: 'pointer',
                        padding: '2px'
                      }}
                    >
                      <X size={14} />
                    </button>
                  )}
                </div>

                {/* Mobile / Webcam Barcode Scanner Button */}
                <button
                  type="button"
                  onClick={() => setShowPosCameraScanner(true)}
                  className="btn-primary"
                  style={{
                    height: '36px',
                    padding: '0 0.85rem',
                    fontSize: '0.78rem',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.35rem',
                    borderRadius: '8px',
                    whiteSpace: 'nowrap',
                    background: 'var(--accent-primary)',
                    color: '#FFFFFF',
                    fontWeight: 700
                  }}
                  title="Scan product barcode directly using your mobile phone camera or webcam without barcode reader"
                >
                  <Camera size={15} color="#FFFFFF" />
                  <span style={{ color: '#FFFFFF' }}>Mobile Scan</span>
                </button>

                {/* Tax default for manually added products; saved products keep their tax class. */}
                <span style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--text-secondary)' }}>Custom:</span>
                <div style={{ display: 'inline-flex', gap: '0.25rem', background: 'var(--bg-main)', padding: '3px', borderRadius: '8px', border: '1px solid var(--border-color)' }}>
                  <button
                    type="button"
                    onClick={() => setBillingType('gst')}
                    style={{
                      padding: '0.25rem 0.65rem',
                      borderRadius: '6px',
                      border: 'none',
                      fontSize: '0.72rem',
                      fontWeight: 800,
                      fontFamily: 'var(--font-mono)',
                      background: billingType === 'gst' ? 'var(--accent-primary)' : 'transparent',
                      color: billingType === 'gst' ? 'var(--accent-contrast)' : 'var(--text-secondary)',
                      cursor: 'pointer'
                    }}
                  >
                    GST
                  </button>
                  <button
                    type="button"
                    onClick={() => setBillingType('non-gst')}
                    style={{
                      padding: '0.25rem 0.65rem',
                      borderRadius: '6px',
                      border: 'none',
                      fontSize: '0.72rem',
                      fontWeight: 800,
                      fontFamily: 'var(--font-mono)',
                      background: billingType === 'non-gst' ? 'var(--accent-primary)' : 'transparent',
                      color: billingType === 'non-gst' ? 'var(--accent-contrast)' : 'var(--text-secondary)',
                      cursor: 'pointer'
                    }}
                  >
                    Non-GST
                  </button>
                </div>
                {billingType === 'gst' && <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: '0.7rem', fontWeight: 700, color: 'var(--text-secondary)', cursor: 'pointer' }} title="Default for older products without a saved price setting.">
                  <input type="checkbox" checked={priceIncludesGst} onChange={event => setPriceIncludesGst(event.target.checked)} />
                  Price includes GST
                </label>}
              </div>

              {/* Simple category and subcategory filters */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', flex: '1 1 360px', minWidth: 0 }}>
                  <select
                    aria-label="Filter products by category"
                    value={selectedCategory}
                    onChange={event => { setSelectedCategory(event.target.value); setSelectedSubcategory('All'); }}
                    className="input-field"
                    style={{ flex: '1 1 180px', minWidth: 130, height: 34, padding: '0 0.6rem', fontSize: '0.76rem', fontWeight: 700 }}
                  >
                    {categories.map(category => <option key={category} value={category}>{category === 'All' ? 'All categories' : POS_CATEGORY_LABELS[category] || category}</option>)}
                  </select>
                  {subcategories.length > 0 && <select
                    aria-label="Filter products by subcategory"
                    value={selectedSubcategory}
                    onChange={event => setSelectedSubcategory(event.target.value)}
                    className="input-field"
                    style={{ flex: '1 1 180px', minWidth: 130, height: 34, padding: '0 0.6rem', fontSize: '0.76rem', fontWeight: 700 }}
                  >
                    <option value="All">All subcategories</option>
                    {subcategories.map(subcategory => <option key={subcategory} value={subcategory}>{subcategory}</option>)}
                  </select>}
                </div>

                <div style={{ display: 'flex', gap: '0.35rem', alignItems: 'center' }}>
                  <button
                    onClick={() => setShowAddCustomModal(true)}
                    className="hud-pill"
                    style={{ borderColor: 'var(--accent-primary)', color: 'var(--accent-primary)', fontSize: '0.72rem', padding: '0.2rem 0.55rem' }}
                    title="Add custom item to bill"
                  >
                    <Plus size={12} />
                    <span>Custom</span>
                  </button>

                  <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)', fontWeight: 700 }}>
                    {filteredProducts.length}
                  </span>
                </div>
              </div>
            </div>

            {/* Product Grid: High-speed tap cards */}
            <div className="pos-product-catalog-grid" style={{
              maxHeight: 'calc(100vh - 230px)',
              overflowY: 'auto',
              padding: '0 0.35rem 0.35rem 0',
              alignContent: 'start'
            }}>
              {visibleProducts.map(({ item: prod }) => {
                const isOut = prod.stock <= 0;
                const isLowStock = prod.stock > 0 && prod.stock <= (prod.lowStockThreshold || 2);
                const inCartItem = cart.find(c => c.id === prod.id);

                return (
                  <div 
                    key={prod.id} 
                    className="hud-card pos-product-card"
                    onClick={() => !isOut && addToCart(prod)}
                    style={{ 
                      padding: '0.55rem',
                      minHeight: '116px',
                      boxSizing: 'border-box',
                      display: 'flex', 
                      flexDirection: 'column', 
                      justifyContent: 'space-between',
                      opacity: isOut ? 0.45 : 1,
                      cursor: isOut ? 'not-allowed' : 'pointer',
                      border: inCartItem ? '1.5px solid var(--accent-primary)' : isLowStock ? '1px solid var(--status-amber)' : undefined,
                      position: 'relative'
                    }}
                  >
                    {inCartItem && (
                      <div style={{
                        position: 'absolute',
                        top: '6px',
                        right: '6px',
                        background: 'var(--accent-primary)',
                        color: 'var(--accent-contrast)',
                        borderRadius: '999px',
                        padding: '0.1rem 0.4rem',
                        fontSize: '0.66rem',
                        fontWeight: 900,
                        fontFamily: 'var(--font-mono)'
                      }}>
                        {inCartItem.qty} in cart
                      </div>
                    )}

                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.35rem' }}>
                        <span style={{
                          fontSize: '0.62rem',
                          fontFamily: 'var(--font-mono)',
                          fontWeight: 800,
                          textTransform: 'uppercase',
                          color: 'var(--accent-primary)',
                          background: 'rgba(169, 188, 92, 0.1)',
                          padding: '0.1rem 0.35rem',
                          borderRadius: '4px'
                        }}>
                          {prod.brand}
                        </span>
                        
                        {!inCartItem && (
                          <span style={{
                            fontSize: '0.68rem',
                            fontFamily: 'var(--font-mono)',
                            fontWeight: 700,
                            color: isOut ? 'var(--status-red)' : isLowStock ? 'var(--status-amber)' : 'var(--status-green)'
                          }}>
                            ● {isOut ? 'OUT' : prod.stock}
                          </span>
                        )}
                      </div>

                      <h4 style={{ 
                        fontSize: '0.86rem', 
                        fontWeight: 700, 
                        marginTop: 0,
                        marginBottom: '0.2rem',
                        lineHeight: 1.25,
                        display: '-webkit-box',
                        WebkitLineClamp: 2,
                        WebkitBoxOrient: 'vertical',
                        overflow: 'hidden'
                      }}>
                        {prod.name}
                      </h4>

                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.68rem', color: 'var(--text-muted)' }}>
                        <span style={{ fontFamily: 'var(--font-mono)' }}>📍 {prod.rack || 'R-01'}:{prod.bin || 'B-01'}</span>
                      </div>
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: '0.45rem', borderTop: '1px solid var(--border-color)', marginTop: '0.4rem' }}>
                      <div style={{ fontSize: '1.05rem', fontWeight: 900, fontFamily: 'var(--font-heading)', color: 'var(--accent-primary)' }}>
                        ₹{prod.sellPrice.toLocaleString()}
                      </div>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          addToCart(prod);
                        }}
                        disabled={isOut}
                        className="btn-primary"
                        style={{ padding: '0.2rem 0.6rem', fontSize: '0.74rem', fontWeight: 800 }}
                      >
                        + Add
                      </button>
                    </div>
                  </div>
                );
              })}
              {visibleProducts.length < filteredProducts.length && (
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setCatalogLimit(limit => Math.min(limit + 80, filteredProducts.length))}
                  style={{ gridColumn: '1 / -1', justifySelf: 'center', margin: '0.25rem 0 0.5rem' }}
                >
                  Show more products ({filteredProducts.length - visibleProducts.length} remaining)
                </button>
              )}
              {filteredProducts.length === 0 && (
                <div style={{ gridColumn: '1 / -1', padding: '1.5rem', textAlign: 'center', color: 'var(--text-muted)' }}>
                  No products match this category or search.
                </div>
              )}
            </div>
          </div>

          {/* Right: Active Sale Cart & Customer Invoice Details */}
          <div className="hud-card" style={{ padding: '0.95rem', display: 'flex', flexDirection: 'column', height: 'fit-content' }}>
            
            {/* Cart Header */}
            <div style={{ 
              display: 'flex', 
              justifyContent: 'space-between', 
              alignItems: 'center', 
              paddingBottom: '0.55rem',
              borderBottom: '1px solid var(--border-color)',
              marginBottom: '0.65rem' 
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                <ShoppingCart size={16} color="var(--accent-primary)" />
                <h3 style={{ fontSize: '0.98rem', fontWeight: 900, margin: 0, fontFamily: 'var(--font-heading)', letterSpacing: '0.04em' }}>
                  ACTIVE CART
                </h3>
                <span className="mono-tag" style={{ background: 'rgba(169, 188, 92, 0.15)', color: 'var(--accent-primary)', fontWeight: 800 }}>
                  {cart.length} ITEMS
                </span>
              </div>

              {cart.length > 0 && (
                <button 
                  onClick={() => setCart([])} 
                  style={{ fontSize: '0.72rem', color: 'var(--status-red)', display: 'flex', alignItems: 'center', gap: '0.25rem', cursor: 'pointer', border: 'none', background: 'transparent' }}
                  title="Clear Cart"
                >
                  <Trash2 size={13} />
                  <span>Clear</span>
                </button>
              )}
            </div>

            {/* Customer Quick Info */}
            <div style={{ 
              background: 'var(--bg-main)', 
              padding: '0.55rem 0.65rem', 
              borderRadius: '8px', 
              border: '1px solid var(--border-color)',
              marginBottom: '0.65rem' 
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.35rem' }}>
                <div style={{ fontSize: '0.72rem', fontWeight: 800, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                  <User size={12} color="var(--accent-primary)" />
                  <span>CUSTOMER INFO</span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowMoreCustomerFields(!showMoreCustomerFields)}
                  style={{ fontSize: '0.68rem', color: 'var(--accent-primary)', cursor: 'pointer', background: 'transparent', border: 'none' }}
                >
                  {showMoreCustomerFields ? 'Hide Details' : '+ Address & GSTIN'}
                </button>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1fr', gap: '0.4rem' }}>
                <input
                  type="text"
                  placeholder="Customer Name"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  className="input-field"
                  style={{ padding: '0.3rem 0.5rem', fontSize: '0.78rem', fontWeight: 600, height: '32px' }}
                />
                <input
                  type="text"
                  placeholder="Mobile (10 digits)"
                  value={customerPhone}
                  onChange={(e) => handleCustomerPhoneInput(e.target.value)}
                  className="input-field"
                  style={{ padding: '0.3rem 0.5rem', fontSize: '0.78rem', fontFamily: 'var(--font-mono)', height: '32px' }}
                />
              </div>

              {customerMatchHint && (
                <div 
                  onClick={() => handleSelectCustomer(customerMatchHint)}
                  style={{
                    marginTop: '0.35rem',
                    padding: '0.25rem 0.45rem',
                    borderRadius: '4px',
                    background: 'rgba(169, 188, 92, 0.15)',
                    border: '1px solid var(--accent-primary)',
                    fontSize: '0.7rem',
                    color: 'var(--accent-primary)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    cursor: 'pointer'
                  }}
                >
                  <span>✓ Known: <strong>{customerMatchHint.name}</strong></span>
                  <span>₹{customerMatchHint.totalSpent?.toLocaleString()} spent</span>
                </div>
              )}

              {showMoreCustomerFields && (
                <div className="animate-fade-in" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.4rem', marginTop: '0.4rem' }}>
                  <input
                    type="text"
                    placeholder="Address"
                    value={customerAddress}
                    onChange={(e) => setCustomerAddress(e.target.value)}
                    className="input-field"
                    style={{ padding: '0.25rem 0.45rem', fontSize: '0.74rem', height: '30px' }}
                  />
                  <input
                    type="text"
                    placeholder="GSTIN (Optional)"
                    value={customerGstin}
                    onChange={(e) => setCustomerGstin(e.target.value)}
                    className="input-field"
                    style={{ padding: '0.25rem 0.45rem', fontSize: '0.74rem', height: '30px' }}
                  />
                </div>
              )}
            </div>

            {/* Cart Items List */}
            <div style={{ 
              flex: 1, 
              maxHeight: '260px', 
              overflowY: 'auto', 
              marginBottom: '0.65rem',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.4rem'
            }}>
              {cart.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '2rem 1rem', color: 'var(--text-muted)' }}>
                  <ShoppingCart size={24} style={{ margin: '0 auto 0.35rem', opacity: 0.3 }} />
                  <p style={{ fontSize: '0.8rem', margin: 0 }}>Cart empty. Scan or tap items on left.</p>
                </div>
              ) : (
                cart.map(item => (
                  <div 
                    key={item.id} 
                    style={{ 
                      padding: '0.5rem 0.65rem', 
                      borderRadius: '8px', 
                      background: 'var(--bg-main)',
                      border: '1px solid var(--border-color)',
                    }}
                  >
                    {/* Item Title and Delete */}
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.25rem' }}>
                      <div style={{ fontWeight: 800, fontSize: '0.82rem', color: 'var(--text-primary)', flex: 1 }}>
                        {item.name}
                      </div>
                      <button 
                        onClick={() => removeFromCart(item.id)}
                        style={{ color: 'var(--text-muted)', cursor: 'pointer', padding: '0 2px', border: 'none', background: 'transparent' }}
                        title="Remove"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>

                    {/* IMEI selector if present */}
                    {(item.allImeis.length > 0 || item.selectedImeis.length > 0) && (
                      <div style={{ marginBottom: '0.3rem', padding: '0.2rem 0.35rem', background: 'rgba(169, 188, 92, 0.08)', borderRadius: '4px' }}>
                        {item.selectedImeis.map((selectedImei, idx) => (
                          <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                            <span style={{ fontSize: '0.66rem', fontFamily: 'var(--font-mono)', color: 'var(--accent-primary)' }}>{item.identifierLabel || (isMobileStockCategory(item.category) ? 'IMEI' : 'Serial No.') }:</span>
                            {item.allImeis.length > 0 ? (
                              <select
                                value={selectedImei}
                                onChange={(e) => updateItemImei(item.id, idx, e.target.value)}
                                className="input-field"
                                style={{ padding: '0.1rem 0.3rem', fontSize: '0.72rem', fontFamily: 'var(--font-mono)', height: '24px' }}
                              >
                                <option value="">-- Choose {item.identifierLabel || (isMobileStockCategory(item.category) ? 'IMEI' : 'Serial No.')} --</option>
                                {item.allImeis.map(im => (
                                  <option key={im} value={im}>{im}</option>
                                ))}
                              </select>
                            ) : null}
                            <input
                              type="text"
                              placeholder={`Or type ${item.identifierLabel || (isMobileStockCategory(item.category) ? 'IMEI' : 'Serial No.')}...`}
                              value={selectedImei}
                              onChange={(e) => updateItemImei(item.id, idx, e.target.value)}
                              className="input-field"
                              style={{ padding: '0.1rem 0.3rem', fontSize: '0.72rem', fontFamily: 'var(--font-mono)', flex: 1, height: '24px' }}
                            />
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Quantity Stepper & Price */}
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '0.25rem' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
                        <button 
                          onClick={() => updateQty(item.id, -1)}
                          className="btn-secondary"
                          style={{ padding: '0.15rem 0.35rem', height: '22px' }}
                        >
                          <Minus size={11} />
                        </button>
                        <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 800, minWidth: '18px', textAlign: 'center', fontSize: '0.8rem' }}>
                          {item.qty}
                        </span>
                        <button 
                          onClick={() => updateQty(item.id, 1)}
                          className="btn-secondary"
                          style={{ padding: '0.15rem 0.35rem', height: '22px' }}
                        >
                          <Plus size={11} />
                        </button>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
                        <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>@ ₹</span>
                        <input
                          type="number"
                          value={item.rate}
                          onChange={(e) => updateItemRate(item.id, e.target.value)}
                          className="input-field"
                          style={{ width: '75px', padding: '0.15rem 0.3rem', fontSize: '0.78rem', fontWeight: 700, height: '24px' }}
                        />
                      </div>

                      <div style={{ fontFamily: 'var(--font-mono)', fontWeight: 800, fontSize: '0.86rem', color: 'var(--text-primary)' }}>
                        ₹{(item.rate * item.qty).toLocaleString()}
                      </div>
                    </div>
                    <details style={{ marginTop: '0.45rem', borderTop: '1px solid var(--border-color)', paddingTop: '0.35rem' }}>
                      <summary style={{ cursor: 'pointer', fontSize: '0.7rem', fontWeight: 700, color: 'var(--text-secondary)' }}>
                        Product policies ({normalizeProductTerms(item.termsAndConditions).length}) · choose for this bill
                      </summary>
                      <div style={{ display: 'grid', gap: '0.2rem', marginTop: '0.35rem' }}>
                        {STANDARD_PRODUCT_TERMS_PRESETS.map(preset => {
                          const checked = normalizeProductTerms(item.termsAndConditions).includes(preset.text);
                          return (
                            <label key={preset.id} style={{ display: 'flex', alignItems: 'flex-start', gap: '0.35rem', padding: '0.25rem', fontSize: '0.68rem', color: 'var(--text-secondary)', cursor: 'pointer' }}>
                              <input type="checkbox" checked={checked} onChange={() => toggleCartProductTerm(item.id, preset.text)} />
                              <span>{preset.label}</span>
                            </label>
                          );
                        })}
                      </div>
                    </details>
                    <details style={{ marginTop: '0.35rem', borderTop: '1px solid var(--border-color)', paddingTop: '0.35rem' }}>
                      <summary style={{ cursor: 'pointer', fontSize: '0.7rem', fontWeight: 700, color: 'var(--text-secondary)' }}>
                        Warranty {item.warranty ? `· ${item.warranty}` : '· not set'}
                      </summary>
                      <div style={{ display: 'grid', gap: '0.35rem', marginTop: '0.35rem' }}>
                        <label style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.7rem', color: 'var(--text-secondary)', cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            checked={Boolean(item.warrantyIncluded)}
                            onChange={e => toggleItemWarranty(item.id, e.target.checked)}
                          />
                          Include warranty for this product on this bill
                        </label>
                        <input
                          type="text"
                          value={item.warranty || ''}
                          onChange={e => updateItemWarranty(item.id, e.target.value)}
                          className="input-field"
                          placeholder="Enter warranty details for this bill"
                          aria-label={`Warranty details for ${item.name}`}
                          style={{ padding: '0.3rem 0.4rem', fontSize: '0.72rem', height: '30px' }}
                        />
                        {!item.warranty && <span style={{ fontSize: '0.65rem', color: 'var(--text-muted)' }}>No warranty is saved for this product. Add details above if this item is covered.</span>}
                      </div>
                    </details>
                  </div>
                ))
              )}
            </div>

            {/* Financial Summary */}
            <div style={{ 
              borderTop: '1px solid var(--border-color)', 
              paddingTop: '0.55rem',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.25rem',
              fontSize: '0.78rem'
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-secondary)' }}>
                <span>{hasGstItems ? 'GST taxable:' : 'Subtotal:'}</span>
                <span className="font-mono">₹{subtotalBeforeTax.toFixed(2)}</span>
              </div>
              {hasGstItems && hasNonGstItems && <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-secondary)' }}><span>Non-GST items:</span><span className="font-mono">₹{nonGstGross.toFixed(2)}</span></div>}

              {hasGstItems ? (
                <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-secondary)' }}>
                  <span>
                    {saleLines.length && saleLines.every(line => line.priceIncludesGst === saleLines[0].priceIncludesGst)
                      ? (saleLines[0].priceIncludesGst ? 'GST included:' : 'GST added:')
                      : 'GST (per product):'}
                    <button 
                      onClick={() => setIsInterstate(!isInterstate)}
                      style={{ marginLeft: '0.25rem', fontSize: '0.65rem', color: 'var(--accent-primary)', textDecoration: 'underline', cursor: 'pointer', border: 'none', background: 'none' }}
                    >
                      {isInterstate ? '[IGST]' : '[CGST+SGST]'}
                    </button>
                  </span>
                  <span className="font-mono">₹{totalGst.toFixed(2)}</span>
                </div>
              ) : (
                <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-muted)' }}>
                  <span>Tax Class:</span>
                  <span className="font-mono">0% Non-GST</span>
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ color: 'var(--text-secondary)' }}>Discount (₹):</span>
                <input
                  type="number"
                  value={discount}
                  onChange={(e) => setDiscount(e.target.value)}
                  className="input-field"
                  style={{ width: '65px', padding: '0.15rem 0.3rem', fontSize: '0.78rem', textAlign: 'right', height: '24px' }}
                />
              </div>
              <div style={{ display: 'flex', gap: '0.35rem', alignItems: 'center', marginTop: '0.2rem' }}>
                <input type="text" value={spinCouponCode} onChange={event => setSpinCouponCode(event.target.value.toUpperCase())} className="input-field" placeholder="Spin voucher code" aria-label="Spin voucher code" style={{ flex: 1, minWidth: 0, padding: '0.3rem 0.4rem', fontSize: '0.78rem', height: '30px' }} />
                <button type="button" onClick={applySpinCoupon} className="btn-outline" style={{ whiteSpace: 'nowrap', padding: '0.3rem 0.55rem', fontSize: '0.72rem' }}>Apply code</button>
                {spinCoupon && <button type="button" onClick={() => { setSpinCoupon(null); setDiscount(0); setSpinCouponStatus('Code removed.'); }} className="btn-outline" aria-label="Remove voucher">Remove</button>}
              </div>
              {spinCouponStatus && <div role="status" style={{ color: spinCoupon ? 'var(--status-green)' : 'var(--text-secondary)', fontSize: '0.7rem' }}>{spinCouponStatus}</div>}

              {/* GRAND TOTAL SPOTLIGHT */}
              <div style={{ 
                display: 'flex', 
                justifyContent: 'space-between', 
                alignItems: 'baseline', 
                marginTop: '0.35rem', 
                padding: '0.5rem 0.65rem',
                borderRadius: '8px',
                background: 'var(--bg-main)',
                border: '1.5px solid var(--border-color)'
              }}>
                <span style={{ fontFamily: 'var(--font-heading)', fontWeight: 900, fontSize: '0.95rem', letterSpacing: '0.04em' }}>
                  TOTAL DUE
                </span>
                <span style={{ fontFamily: 'var(--font-heading)', fontWeight: 900, fontSize: '1.45rem', color: 'var(--accent-primary)', letterSpacing: '-0.02em' }}>
                  ₹{grandTotal.toLocaleString()}
                </span>
              </div>
              {role === 'admin' && cart.length > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', marginTop: '0.45rem', padding: '0.4rem 0.65rem', borderRadius: '7px', background: totalProfit < 0 ? 'var(--status-red-bg)' : 'var(--status-green-bg)', color: totalProfit < 0 ? 'var(--status-red)' : 'var(--status-green)', fontSize: '0.76rem' }}>
                  <div>
                    <strong>{totalProfit < 0 ? 'Estimated loss' : 'Estimated profit'}</strong>
                    <span style={{ display: 'block', fontSize: '0.68rem', color: 'var(--text-secondary)' }}>
                      {totalCostCoverage
                        ? `₹${grandTotal.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} final sale − ₹${totalProfitCostBasis.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} recorded purchase cost; discount applied once. GST is shown separately.`
                        : 'Some item purchase costs are missing; profit is incomplete.'}
                    </span>
                  </div>
                  <strong style={{ fontFamily: 'var(--font-mono)', whiteSpace: 'nowrap', color: totalProfit < 0 ? 'var(--status-red)' : 'var(--status-green)' }}>
                    {totalCostCoverage ? `${totalProfit < 0 ? '−' : '+'}₹${Math.abs(totalProfit).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : 'Incomplete'}
                  </strong>
                </div>
              )}
            </div>

            {/* Unified payment entry point */}
            <button
              onClick={handleInitiatePayment}
              disabled={cart.length === 0}
              style={{
                marginTop: '0.45rem',
                width: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '0.45rem',
                padding: '0.55rem',
                borderRadius: '6px',
                background: cart.length === 0 ? 'var(--bg-main)' : 'var(--surface-secondary)',
                color: cart.length === 0 ? 'var(--text-muted)' : 'var(--text-primary)',
                fontFamily: 'var(--font-heading)',
                fontSize: '0.82rem',
                fontWeight: 800,
                border: '1px solid var(--border-color)',
                cursor: cart.length === 0 ? 'not-allowed' : 'pointer',
                transition: 'all 0.2s ease'
              }}
              title="Choose a payment method and complete the sale"
            >
              <CreditCard size={15} />
              <span>Pay / Make Payment (₹{grandTotal.toLocaleString()})</span>
            </button>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* 2. PAST INVOICES ARCHIVE & EDITING                                       */}
      {/* ========================================================================= */}
      {activePosTab === 'invoices' && (
        <div className="hud-card" style={{ padding: '1rem', marginTop: '0.75rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.85rem', flexWrap: 'wrap', gap: '0.5rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <History size={16} color="var(--accent-primary)" />
              <h3 style={{ fontSize: '1rem', fontWeight: 900, margin: 0, fontFamily: 'var(--font-heading)', letterSpacing: '0.04em' }}>
                INVOICES ARCHIVE
              </h3>
              <span className="mono-tag" style={{ background: 'rgba(169, 188, 92, 0.15)', color: 'var(--accent-primary)', fontWeight: 800 }}>
                {filteredInvoices.length} RECORDS
              </span>
            </div>

            <div style={{ width: '300px', position: 'relative' }}>
              <Search size={14} style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
              <input
                type="text"
                placeholder="Search invoice #, customer, phone, item..."
                value={invoiceSearchTerm}
                onChange={(e) => setInvoiceSearchTerm(e.target.value)}
                className="input-field"
                style={{ paddingLeft: '2rem', height: '32px', fontSize: '0.8rem', borderRadius: '8px' }}
              />
            </div>
          </div>

          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.86rem' }}>
              <thead>
                <tr style={{ borderBottom: '2px solid var(--border-color)', textAlign: 'left', color: 'var(--text-secondary)' }}>
                  <th style={{ padding: '0.65rem 0.5rem' }}>Invoice #</th>
                  <th style={{ padding: '0.65rem 0.5rem' }}>Date</th>
                  <th style={{ padding: '0.65rem 0.5rem' }}>Customer Details</th>
                  <th style={{ padding: '0.65rem 0.5rem' }}>Items & IMEIs</th>
                  <th style={{ padding: '0.65rem 0.5rem', textAlign: 'right' }}>Total Amount</th>
                  <th style={{ padding: '0.65rem 0.5rem' }}>Payment</th>
                  <th style={{ padding: '0.65rem 0.5rem', textAlign: 'center' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredInvoices.map((inv) => (
                  <tr key={inv.invoiceNo} style={{ borderBottom: '1px solid var(--border-color)' }}>
                    <td style={{ padding: '0.75rem 0.5rem', fontWeight: 700 }}>
                      <span className="mono-tag" style={{ background: 'var(--illoca-blue-subtle)', color: 'var(--accent-primary)' }}>
                        {inv.invoiceNo}
                      </span>
                      {inv.isNonGst && (
                        <div style={{ fontSize: '0.65rem', color: 'var(--status-amber)', fontWeight: 600 }}>Non-GST</div>
                      )}
                    </td>

                    <td style={{ padding: '0.75rem 0.5rem', color: 'var(--text-secondary)', fontSize: '0.82rem' }}>
                      {inv.date}
                    </td>

                    <td style={{ padding: '0.75rem 0.5rem' }}>
                      <div style={{ fontWeight: 700, color: 'var(--text-primary)' }}>
                        {inv.customerName}
                      </div>
                      <div style={{ fontSize: '0.74rem', color: 'var(--text-secondary)' }}>
                        {inv.customerPhone ? `Ph: ${inv.customerPhone}` : 'No phone recorded'}
                      </div>
                      {inv.customerAddress && (
                        <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                          {inv.customerAddress}
                        </div>
                      )}
                    </td>

                    <td style={{ padding: '0.75rem 0.5rem' }}>
                      {inv.items && inv.items.map((it, idx) => (
                        <div key={idx} style={{ fontSize: '0.78rem', marginBottom: '0.2rem' }}>
                          <span style={{ fontWeight: 600 }}>{it.name}</span>
                          <span style={{ color: 'var(--text-muted)' }}> x{it.qty}</span>
                          {it.imeis && it.imeis.length > 0 && (
                            <div style={{ fontSize: '0.7rem', color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)' }}>
                              {isMobileStockCategory(it.category) ? 'IMEI' : 'Serial No.'}: {it.imeis.join(', ')}
                            </div>
                          )}
                          {it.warranty && (
                            <div style={{ fontSize: '0.68rem', color: 'var(--accent-primary)' }}>
                              🛡️ {it.warranty}
                            </div>
                          )}
                        </div>
                      ))}
                      {inv.notes && (
                        <div style={{ fontSize: '0.7rem', fontStyle: 'italic', color: 'var(--text-muted)' }}>
                          Note: {inv.notes}
                        </div>
                      )}
                    </td>

                    <td style={{ padding: '0.75rem 0.5rem', textAlign: 'right', fontWeight: 800, fontFamily: 'var(--font-mono)', color: 'var(--accent-primary)', fontSize: '0.95rem' }}>
                      ₹{inv.grandTotal?.toLocaleString()}
                    </td>

                    <td style={{ padding: '0.75rem 0.5rem' }}>
                      <span className="mono-tag">{inv.paymentMode}</span>
                      {inv.khataDue > 0 && (
                        <div style={{ fontSize: '0.7rem', color: 'var(--status-red)', fontWeight: 700 }}>
                          Due: ₹{inv.khataDue.toLocaleString()}
                        </div>
                      )}
                    </td>

                    <td style={{ padding: '0.75rem 0.5rem', textAlign: 'center' }}>
                      <div style={{ display: 'inline-flex', gap: '0.3rem' }}>
                        <button
                          onClick={() => handleOpenEditInvoice(inv)}
                          className="btn-secondary"
                          style={{ padding: '0.3rem 0.55rem', fontSize: '0.72rem', display: 'flex', alignItems: 'center', gap: '0.3rem' }}
                          title="Edit Customer Name, Mobile, Items, and Rates"
                        >
                          <Edit2 size={12} color="var(--accent-primary)" />
                          <span>Edit Data</span>
                        </button>

                        <button
                          onClick={() => onPrintInvoice(inv, 'thermal')}
                          className="btn-outline"
                          style={{ padding: '0.3rem 0.55rem', fontSize: '0.72rem' }}
                          title="Print Thermal 3-inch Receipt"
                        >
                          <Printer size={12} />
                          <span>Thermal</span>
                        </button>

                        <button
                          onClick={() => onPrintInvoice(inv, 'a4')}
                          className="btn-outline"
                          style={{ padding: '0.3rem 0.55rem', fontSize: '0.72rem' }}
                          title="Print Full A4 Invoice"
                        >
                          <FileText size={12} />
                          <span>A4</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL: ADD CUSTOM / UNLISTED ITEM TO CART                                 */}
      {/* ========================================================================= */}
      {showAddCustomModal && (
        <div 
          className="drawer-overlay" 
          onClick={() => setShowAddCustomModal(false)}
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 4000, padding: '1rem' }}
        >
          <div 
            className="illoca-card animate-fade-in" 
            onClick={(e) => e.stopPropagation()}
            style={{ maxWidth: '520px', width: '100%', padding: '1.5rem', background: 'var(--surface-primary)' }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', borderBottom: '1px solid var(--border-color)', paddingBottom: '0.5rem' }}>
              <div style={{ fontWeight: 800, fontSize: '1.1rem' }}>+ Add Custom / Unlisted Item to Invoice</div>
              <button onClick={() => setShowAddCustomModal(false)} style={{ border: 'none', background: 'transparent', cursor: 'pointer', fontSize: '1.2rem' }}>✕</button>
            </div>

            <form onSubmit={handleAddCustomItem} style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
              <div>
                <label style={{ fontSize: '0.76rem', fontWeight: 600, display: 'block', marginBottom: '0.25rem' }}>
                  Product Name / Service Description *
                </label>
                <input
                  type="text"
                  placeholder="e.g. Tempered Glass + Matte Back Cover Combo"
                  value={customItemName}
                  onChange={(e) => setCustomItemName(e.target.value)}
                  required
                  className="input-field"
                  autoFocus
                />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
                <div>
                  <label style={{ fontSize: '0.76rem', fontWeight: 600, display: 'block', marginBottom: '0.25rem' }}>
                    Selling Price (₹) *
                  </label>
                  <input
                    type="number"
                    placeholder="e.g. 450"
                    value={customItemPrice}
                    onChange={(e) => setCustomItemPrice(e.target.value)}
                    required
                    className="input-field"
                    style={{ fontWeight: 700 }}
                  />
                </div>

                <div>
                  <label style={{ fontSize: '0.76rem', fontWeight: 600, display: 'block', marginBottom: '0.25rem' }}>
                    Quantity
                  </label>
                  <input
                    type="number"
                    min="1"
                    value={customItemQty}
                    onChange={(e) => setCustomItemQty(e.target.value)}
                    className="input-field"
                  />
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
                <div>
                  <label style={{ fontSize: '0.76rem', fontWeight: 600, display: 'block', marginBottom: '0.25rem' }}>
                    Warranty Term
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. 6 Months Store Warranty"
                    value={customItemWarranty}
                    onChange={(e) => setCustomItemWarranty(e.target.value)}
                    className="input-field"
                  />
                </div>

                <div>
                  <label style={{ fontSize: '0.76rem', fontWeight: 600, display: 'block', marginBottom: '0.25rem' }}>
                    Serial / IMEI (Optional)
                  </label>
                  <input
                    type="text"
                    placeholder="Scan or type serial"
                    value={customItemImei}
                    onChange={(e) => setCustomItemImei(e.target.value)}
                    className="input-field"
                    style={{ fontFamily: 'var(--font-mono)' }}
                  />
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '0.5rem', borderTop: '1px solid var(--border-color)', paddingTop: '0.75rem' }}>
                <button type="button" onClick={() => setShowAddCustomModal(false)} className="btn-outline">
                  Cancel
                </button>
                <button type="submit" className="btn-primary">
                  Add to Cart
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL: EDIT INVOICE DATA (CUSTOMER NAME, MOBILE, ITEMS, PRICE, WARRANTY)  */}
      {/* ========================================================================= */}
      {editingInvoiceModal && invoiceToEdit && (
        <div 
          className="drawer-overlay" 
          onClick={() => setEditingInvoiceModal(false)}
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 5000, padding: '1rem' }}
        >
          <div 
            className="illoca-card animate-fade-in" 
            onClick={(e) => e.stopPropagation()}
            style={{ 
              maxWidth: '680px', 
              width: '100%', 
              maxHeight: '92vh', 
              overflowY: 'auto',
              padding: '1.5rem', 
              background: 'var(--surface-primary)',
              boxShadow: '0 20px 45px rgba(0,0,0,0.5)',
              border: '1px solid var(--border-accent)'
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', borderBottom: '1px solid var(--border-color)', paddingBottom: '0.75rem', marginBottom: '1rem' }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <Edit2 size={18} color="var(--accent-primary)" />
                  <h3 style={{ fontSize: '1.2rem', fontWeight: 800, margin: 0 }}>
                    Edit Invoice Data — #{invoiceToEdit.invoiceNo}
                  </h3>
                </div>
                <div style={{ fontSize: '0.74rem', color: 'var(--text-secondary)', marginTop: '0.2rem' }}>
                  Update customer information, item titles, prices, discounts, and warranty terms. Process quantity or IMEI/serial corrections through Returns & Replacements to keep stock accurate.
                </div>
              </div>
              <button onClick={() => setEditingInvoiceModal(false)} style={{ border: 'none', background: 'transparent', cursor: 'pointer', fontSize: '1.25rem' }}>✕</button>
            </div>

            {/* Customer Details Editing */}
            <div style={{ background: 'var(--surface-card)', padding: '0.85rem', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-color)', marginBottom: '1rem' }}>
              <div style={{ fontSize: '0.8rem', fontWeight: 700, marginBottom: '0.45rem', color: 'var(--text-primary)' }}>
                Customer Information on Bill
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1fr', gap: '0.65rem' }}>
                <div>
                  <label style={{ fontSize: '0.72rem', fontWeight: 600, display: 'block', marginBottom: '0.2rem' }}>
                    Customer Full Name *
                  </label>
                  <input
                    type="text"
                    value={invoiceToEdit.customerName}
                    onChange={(e) => setInvoiceToEdit({ ...invoiceToEdit, customerName: e.target.value })}
                    required
                    className="input-field"
                  />
                </div>

                <div>
                  <label style={{ fontSize: '0.72rem', fontWeight: 600, display: 'block', marginBottom: '0.2rem' }}>
                    Customer Mobile Number *
                  </label>
                  <input
                    type="text"
                    value={invoiceToEdit.customerPhone || ''}
                    onChange={(e) => setInvoiceToEdit({ ...invoiceToEdit, customerPhone: e.target.value })}
                    className="input-field"
                  />
                </div>

                <div>
                  <label style={{ fontSize: '0.72rem', fontWeight: 600, display: 'block', marginBottom: '0.2rem' }}>
                    Residential Address
                  </label>
                  <input
                    type="text"
                    value={invoiceToEdit.customerAddress || ''}
                    onChange={(e) => setInvoiceToEdit({ ...invoiceToEdit, customerAddress: e.target.value })}
                    className="input-field"
                  />
                </div>

                <div>
                  <label style={{ fontSize: '0.72rem', fontWeight: 600, display: 'block', marginBottom: '0.2rem' }}>
                    Customer GSTIN
                  </label>
                  <input
                    type="text"
                    value={invoiceToEdit.customerGstin || ''}
                    onChange={(e) => setInvoiceToEdit({ ...invoiceToEdit, customerGstin: e.target.value })}
                    className="input-field"
                  />
                </div>
              </div>
            </div>

            {/* Line Items Editing */}
            <div style={{ marginBottom: '1rem' }}>
              <div style={{ fontSize: '0.8rem', fontWeight: 700, marginBottom: '0.45rem', color: 'var(--text-primary)' }}>
                Invoice Items & Pricing
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                {invoiceToEdit.items.map((item, idx) => (
                  <div key={idx} style={{ padding: '0.65rem', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-color)', background: 'var(--surface-primary)' }}>
                    <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr', gap: '0.5rem', marginBottom: '0.4rem' }}>
                      <div>
                        <label style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>Item Title</label>
                        <input
                          type="text"
                          value={item.name}
                          onChange={(e) => {
                            const newItems = [...invoiceToEdit.items];
                            newItems[idx].name = e.target.value;
                            setInvoiceToEdit({ ...invoiceToEdit, items: newItems });
                          }}
                          className="input-field"
                          style={{ fontSize: '0.8rem', fontWeight: 600 }}
                        />
                      </div>

                      <div>
                        <label style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>Rate / Price (₹)</label>
                        <input
                          type="number"
                          value={item.rate}
                          onChange={(e) => {
                            const newItems = [...invoiceToEdit.items];
                            newItems[idx].rate = parseFloat(e.target.value) || 0;
                            setInvoiceToEdit({ ...invoiceToEdit, items: newItems });
                          }}
                          className="input-field"
                          style={{ fontSize: '0.8rem', fontWeight: 700 }}
                        />
                      </div>

                      <div>
                        <label style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>Quantity</label>
                        <input
                          type="number"
                          value={item.qty}
                          readOnly
                          className="input-field"
                          style={{ fontSize: '0.8rem' }}
                        />
                      </div>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1fr', gap: '0.5rem' }}>
                      <div>
                        <label style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>IMEI(s) / Serial (Comma separated)</label>
                        <input
                          type="text"
                          value={(item.imeis && item.imeis.join(', ')) || ''}
                          readOnly
                          className="input-field"
                          style={{ fontSize: '0.75rem', fontFamily: 'var(--font-mono)' }}
                        />
                      </div>

                      <div>
                        <label style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>Warranty Term</label>
                        <input
                          type="text"
                          value={item.warranty || ''}
                          onChange={(e) => {
                            const newItems = [...invoiceToEdit.items];
                            newItems[idx].warranty = e.target.value;
                            setInvoiceToEdit({ ...invoiceToEdit, items: newItems });
                          }}
                          className="input-field"
                          style={{ fontSize: '0.75rem' }}
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Invoice Remarks & Payment Mode */}
            <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1fr', gap: '0.75rem', marginBottom: '1rem' }}>
              <div>
                <label style={{ fontSize: '0.74rem', fontWeight: 600, display: 'block', marginBottom: '0.25rem' }}>
                  Invoice Notes / Terms
                </label>
                <textarea
                  value={invoiceToEdit.notes || ''}
                  onChange={(e) => setInvoiceToEdit({ ...invoiceToEdit, notes: e.target.value })}
                  rows={2}
                  className="input-field"
                  style={{ fontSize: '0.78rem', resize: 'vertical' }}
                />
              </div>

              <div>
                <label style={{ fontSize: '0.74rem', fontWeight: 600, display: 'block', marginBottom: '0.25rem' }}>
                  Payment Mode
                </label>
                <select
                  value={invoiceToEdit.paymentMode}
                  onChange={(e) => setInvoiceToEdit({ ...invoiceToEdit, paymentMode: e.target.value })}
                  className="input-field"
                >
                  <option value="UPI">UPI</option>
                  <option value="Cash">Cash</option>
                  <option value="Card">Card</option>
                  <option value="Khata">Khata (Credit)</option>
                </select>

                <label style={{ fontSize: '0.74rem', fontWeight: 600, display: 'block', marginTop: '0.4rem', marginBottom: '0.25rem' }}>
                  Discount (₹)
                </label>
                <input
                  type="number"
                  value={invoiceToEdit.discount || 0}
                  onChange={(e) => setInvoiceToEdit({ ...invoiceToEdit, discount: parseFloat(e.target.value) || 0 })}
                  className="input-field"
                />
              </div>
            </div>

            {/* Modal Actions */}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.65rem', borderTop: '1px solid var(--border-color)', paddingTop: '0.85rem' }}>
              <button 
                type="button" 
                onClick={() => setEditingInvoiceModal(false)}
                className="btn-outline"
              >
                Cancel
              </button>

              <button 
                type="button" 
                onClick={() => handleSaveInvoiceEdit()}
                className="btn-secondary"
                style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}
              >
                <Save size={15} />
                <span>Save Changes</span>
              </button>

              <button 
                type="button" 
                onClick={() => handleSaveInvoiceEdit('thermal')}
                className="btn-primary"
                style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}
              >
                <Printer size={15} />
                <span>Save & Print Thermal</span>
              </button>

              <button 
                type="button" 
                onClick={() => handleSaveInvoiceEdit('a4')}
                className="btn-primary"
                style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', background: '#10B981', borderColor: '#10B981' }}
              >
                <FileText size={15} />
                <span>Save & Print A4</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* PAYMENT VERIFICATION MODAL — Bill payment receive hone ke baad hi generate/print ho */}
      {showPaymentVerifyModal && (
        <div className="drawer-overlay no-print" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem', zIndex: 3000 }}>
          <div className="illoca-card animate-fade-in" style={{ maxWidth: '540px', width: '100%', padding: '1.5rem', background: 'var(--surface-primary)', maxHeight: '92vh', overflowY: 'auto' }}>
            
            {/* Modal Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '1rem', paddingBottom: '0.75rem', borderBottom: '1px solid var(--border-color)' }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                  <span className="mono-tag" style={{ background: 'var(--status-amber-bg)', color: 'var(--status-amber)', fontWeight: 800 }}>
                    ⚠️ STEP 1: PAYMENT VERIFICATION
                  </span>
                </div>
                <h3 style={{ margin: '0.35rem 0 0 0', fontSize: '1.25rem', fontWeight: 800 }}>
                  Collect & Confirm Payment
                </h3>
                <p style={{ margin: '0.15rem 0 0 0', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                  Final Invoice # and stock deduction will occur only after payment is received.
                </p>
              </div>
              <button 
                onClick={() => setShowPaymentVerifyModal(false)}
                className="btn-secondary"
                style={{ padding: '0.3rem 0.55rem' }}
                title="Cancel & Return to Cart"
              >
                <X size={16} />
              </button>
            </div>

            {/* Bill Amount Spotlight Card */}
            <div style={{
              background: 'var(--surface-card)',
              borderRadius: 'var(--radius-md)',
              border: '1px solid var(--border-color)',
              padding: '1rem',
              marginBottom: '1.25rem',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center'
            }}>
              <div>
                <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', textTransform: 'uppercase', fontWeight: 700 }}>
                  Net Amount To Collect
                </div>
                <div style={{ fontSize: '1.85rem', fontWeight: 900, color: 'var(--accent-primary)', fontFamily: 'var(--font-heading)' }}>
                  ₹{grandTotal.toLocaleString()}
                </div>
                <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                  {cart.length} Items • Customer: <strong>{customerName || 'Counter Customer'}</strong>
                </div>
              </div>

              <div style={{ textAlign: 'right' }}>
                <span className="mono-tag" style={{
                  background: isNonGst ? 'var(--status-amber-bg)' : 'var(--status-green-bg)',
                  color: isNonGst ? 'var(--status-amber)' : 'var(--status-green)',
                  fontWeight: 700
                }}>
                  {saleLines.some(line => line.isGst) && saleLines.some(line => !line.isGst) ? 'GST + Non-GST bills' : (saleLines.some(line => line.isGst) ? 'GST Tax Invoice' : 'Non-GST Cash Memo')}
                </span>
                {customerPhone && (
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
                    📱 {customerPhone}
                  </div>
                )}
              </div>
            </div>

            {/* Payment Method Tabs */}
            <div style={{ marginBottom: '1.25rem' }}>
              <label className="input-label" style={{ marginBottom: '0.45rem', fontWeight: 700, fontSize: '0.82rem' }}>
                Select Received Payment Method:
              </label>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '0.5rem' }}>
                {[
                  { id: 'UPI', label: 'Online UPI', Icon: QrCode },
                  { id: 'Cash', label: 'Cash', Icon: IndianRupee },
                  { id: 'Split', label: 'Split Cash + UPI', Icon: Zap },
                  { id: 'EMI', label: 'EMI Finance', Icon: Landmark },
                  { id: 'Card', label: 'Card', Icon: CreditCard },
                  { id: 'Advance', label: 'Advance / Part Payment', Icon: IndianRupee },
                  { id: 'Khata', label: 'Khata', Icon: FileText },
                ].map(pm => (
                  <button
                    key={pm.id}
                    type="button"
                    onClick={() => setPaymentMode(pm.id)}
                    aria-pressed={paymentMode === pm.id}
                    style={{
                      minHeight: '72px',
                      padding: '0.65rem 0.4rem',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '0.35rem',
                      fontSize: '0.78rem',
                      lineHeight: 1.2,
                      fontWeight: paymentMode === pm.id ? 850 : 650,
                      borderRadius: '10px',
                      border: paymentMode === pm.id ? '2px solid var(--accent-primary)' : '1px solid var(--border-color)',
                      background: paymentMode === pm.id ? 'var(--accent-primary)' : 'var(--bg-main)',
                      color: paymentMode === pm.id ? 'var(--accent-contrast, #FFFFFF)' : 'var(--text-primary)',
                      cursor: 'pointer',
                      textAlign: 'center',
                      transition: 'var(--transition-smooth)',
                      boxShadow: paymentMode === pm.id ? '0 3px 10px rgba(12, 91, 67, 0.22)' : '0 1px 3px rgba(0,0,0,0.05)'
                    }}
                  >
                    <pm.Icon size={19} strokeWidth={2.2} />
                    <span>{pm.label}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* ========================================================================= */}
            {/* 1. ONLINE UPI QR PAYMENT PANEL WITH MANUAL VERIFICATION */}
            {/* ========================================================================= */}
            {paymentMode === 'UPI' && (
              <div style={{
                background: 'var(--surface-primary)',
                border: '1.5px solid var(--accent-primary)',
                borderRadius: 'var(--radius-md)',
                padding: '1.15rem',
                marginBottom: '1.25rem',
                textAlign: 'center'
              }}>
                <div style={{ fontSize: '0.88rem', fontWeight: 800, color: 'var(--accent-primary)', marginBottom: '0.5rem' }}>
                  Customer Scans Dynamic UPI QR Code
                </div>

                {/* Multiple Bank / UPI Account Selector (If > 1 account configured) */}
                {upiAccountsList.length > 1 && (
                  <div style={{ display: 'flex', justifyContent: 'center', gap: '0.4rem', flexWrap: 'wrap', marginBottom: '0.75rem' }}>
                    {upiAccountsList.map(acc => (
                      <button
                        key={acc.id}
                        type="button"
                        onClick={() => setSelectedUpiAccountId(acc.id)}
                        style={{
                          padding: '0.3rem 0.65rem',
                          borderRadius: '20px',
                          fontSize: '0.74rem',
                          fontWeight: selectedUpiAccountId === acc.id ? 800 : 500,
                          background: selectedUpiAccountId === acc.id ? 'var(--accent-primary)' : 'var(--surface-card)',
                          color: selectedUpiAccountId === acc.id ? '#FFFFFF' : 'var(--text-secondary)',
                          border: selectedUpiAccountId === acc.id ? '1px solid var(--accent-primary)' : '1px solid var(--border-color)',
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.35rem'
                        }}
                      >
                        <Landmark size={12} />
                        <span>{acc.bankName || 'UPI Bank'}</span>
                        {acc.isDefault && <span style={{ fontSize: '0.65rem', color: '#FEF08A' }}>★</span>}
                      </button>
                    ))}
                  </div>
                )}

                {/* Toggle: Dynamic QR (Amount pre-filled) vs Uploaded Standee QR */}
                {currentUpiAccount.qrCodeImage && (
                  <div style={{ display: 'inline-flex', background: 'var(--surface-card)', padding: '2px', borderRadius: '6px', border: '1px solid var(--border-color)', marginBottom: '0.65rem' }}>
                    <button
                      type="button"
                      onClick={() => setQrDisplayMode('dynamic')}
                      style={{
                        padding: '0.25rem 0.6rem',
                        fontSize: '0.72rem',
                        fontWeight: qrDisplayMode === 'dynamic' ? 800 : 500,
                        background: qrDisplayMode === 'dynamic' ? 'var(--accent-primary)' : 'transparent',
                        color: qrDisplayMode === 'dynamic' ? '#FFF' : 'var(--text-secondary)',
                        border: 'none',
                        borderRadius: '4px',
                        cursor: 'pointer'
                      }}
                    >
                      ⚡ Dynamic QR (₹{grandTotal})
                    </button>
                    <button
                      type="button"
                      onClick={() => setQrDisplayMode('standee')}
                      style={{
                        padding: '0.25rem 0.6rem',
                        fontSize: '0.72rem',
                        fontWeight: qrDisplayMode === 'standee' ? 800 : 500,
                        background: qrDisplayMode === 'standee' ? 'var(--accent-primary)' : 'transparent',
                        color: qrDisplayMode === 'standee' ? '#FFF' : 'var(--text-secondary)',
                        border: 'none',
                        borderRadius: '4px',
                        cursor: 'pointer'
                      }}
                    >
                      🖼️ Shop Standee QR
                    </button>
                  </div>
                )}
                
                <div style={{
                  background: '#FFFFFF',
                  padding: '0.75rem',
                  borderRadius: 'var(--radius-sm)',
                  display: 'inline-block',
                  boxShadow: '0 4px 12px rgba(0,0,0,0.08)',
                  marginBottom: '0.65rem'
                }}>
                  {qrDisplayMode === 'standee' && currentUpiAccount.qrCodeImage ? (
                    <div>
                      <img
                        src={currentUpiAccount.qrCodeImage}
                        alt="Shop Standee QR"
                        style={{ width: '190px', height: '190px', objectFit: 'contain', display: 'block', margin: '0 auto' }}
                      />
                      <div style={{ fontSize: '0.74rem', fontWeight: 800, color: '#0A0D14', marginTop: '0.35rem' }}>
                        Scan Standee & Enter ₹{grandTotal.toLocaleString()}
                      </div>
                    </div>
                  ) : (
                    <div>
                      <img
                        src={getUpiQrUrl(currentUpiAccount.upiId || 'alzino.bodhan@okhdfcbank', currentUpiAccount.accountName || shopConfig.name || 'ALZINO', grandTotal, 'BILL')}
                        alt="Scan Dynamic UPI QR Code"
                        style={{ width: '190px', height: '190px', display: 'block', margin: '0 auto' }}
                      />
                      <div style={{ fontSize: '0.78rem', fontWeight: 800, color: '#0A0D14', marginTop: '0.35rem' }}>
                        Pay: ₹{grandTotal.toLocaleString()}
                      </div>
                    </div>
                  )}
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.25rem', marginBottom: '0.85rem' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.5rem' }}>
                    <span style={{ fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
                      UPI ID: <strong style={{ color: 'var(--text-primary)', fontFamily: 'var(--font-mono)' }}>{currentUpiAccount.upiId || 'alzino.bodhan@okhdfcbank'}</strong>
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(currentUpiAccount.upiId || 'alzino.bodhan@okhdfcbank');
                        setCopiedUpi(true);
                        setTimeout(() => setCopiedUpi(false), 2000);
                      }}
                      style={{
                        background: 'var(--surface-card)',
                        border: '1px solid var(--border-color)',
                        padding: '0.2rem 0.45rem',
                        borderRadius: 'var(--radius-sm)',
                        fontSize: '0.7rem',
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.25rem',
                        color: copiedUpi ? 'var(--status-green)' : 'var(--text-secondary)'
                      }}
                    >
                      {copiedUpi ? <Check size={12} /> : <Copy size={12} />}
                      <span>{copiedUpi ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                  {currentUpiAccount.bankName && (
                    <div style={{ fontSize: '0.7rem', color: 'var(--accent-primary)', fontWeight: 600 }}>
                      🏦 {currentUpiAccount.bankName} {currentUpiAccount.accountName ? `(${currentUpiAccount.accountName})` : ''}
                    </div>
                  )}
                </div>

                <div style={{ textAlign: 'left', marginBottom: '0.75rem' }}>
                  <label className="input-label" style={{ fontSize: '0.75rem', fontWeight: 700 }}>
                    UPI UTR / transaction ID (required):
                  </label>
                  <input
                    type="text"
                    value={upiTxnRef}
                    onChange={(e) => setUpiTxnRef(e.target.value)}
                    placeholder="Enter the transaction ID shown in the payment app"
                    className="input-field"
                    style={{ fontSize: '0.85rem', padding: '0.45rem 0.65rem', fontFamily: 'var(--font-mono)' }}
                  />
                </div>

                {/* Manual Verification Checkbox */}
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', textAlign: 'left', background: 'var(--surface-card)', padding: '0.55rem 0.75rem', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-color)', marginBottom: '0.95rem', cursor: 'pointer', fontSize: '0.78rem' }}>
                  <input
                    type="checkbox"
                    checked={upiVerified}
                    onChange={(e) => setUpiVerified(e.target.checked)}
                    style={{ accentColor: 'var(--accent-primary)', width: '16px', height: '16px', cursor: 'pointer' }}
                  />
                  <span>
                    <strong>Payment Alert Verified</strong> in PhonePe / GPay Soundbox or Bank SMS
                  </span>
                </label>

                <button
                  type="button"
                  onClick={() => handleConfirmAndGenerateInvoice()}
                  disabled={!upiTxnRef.trim() || !upiVerified}
                  className="btn-primary"
                  style={{ width: '100%', justifyContent: 'center', padding: '0.75rem', fontSize: '0.92rem' }}
                >
                  <CheckCircle2 size={18} />
                  <span>Payment Done · Create Invoice (₹{grandTotal.toLocaleString()})</span>
                </button>
              </div>
            )}

            {/* ========================================================================= */}
            {/* 2. CASH PAYMENT PANEL */}
            {/* ========================================================================= */}
            {paymentMode === 'Cash' && (
              <div style={{
                background: 'var(--surface-primary)',
                border: '1.5px solid var(--border-color)',
                borderRadius: 'var(--radius-md)',
                padding: '1.15rem',
                marginBottom: '1.25rem'
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
                  <span style={{ fontWeight: 800, fontSize: '0.9rem' }}>💵 Cash Payment Counter</span>
                  <span className="mono-tag" style={{ background: 'var(--status-green-bg)', color: 'var(--status-green)' }}>
                    Exact Tender & Change
                  </span>
                </div>

                <div style={{ marginBottom: '0.85rem' }}>
                  <label className="input-label" htmlFor="cash-received-amount" style={{ fontWeight: 700, marginBottom: '0.4rem' }}>Cash received (₹):</label>
                  <input
                    id="cash-received-amount"
                    type="number"
                    min="0"
                    step="0.01"
                    value={cashReceivedAmount || ''}
                    onChange={event => setCashReceivedAmount(Math.max(0, Number(event.target.value) || 0))}
                    className="input-field"
                    inputMode="decimal"
                    placeholder="Enter amount received"
                    style={{ padding: '0.55rem 0.65rem', fontFamily: 'var(--font-mono)', fontWeight: 700 }}
                  />
                </div>

                {/* Live Return Change Calculator */}
                <div style={{
                  background: 'var(--surface-card)',
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid var(--border-color)',
                  padding: '0.75rem',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  marginBottom: '1rem'
                }}>
                  <span style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
                    Change to Return to Customer:
                  </span>
                  <span style={{
                    fontSize: '1.25rem',
                    fontWeight: 900,
                    fontFamily: 'var(--font-mono)',
                    color: cashReceivedAmount >= grandTotal ? 'var(--status-green)' : 'var(--status-amber)'
                  }}>
                    ₹{Math.max(0, cashReceivedAmount - grandTotal).toLocaleString()}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => handleConfirmAndGenerateInvoice()}
                  disabled={cashReceivedAmount < grandTotal}
                  className="btn-primary"
                  style={{ width: '100%', justifyContent: 'center', padding: '0.75rem', fontSize: '0.92rem' }}
                >
                  <CheckCircle2 size={18} />
                  <span>Payment Done · Create Invoice (₹{grandTotal.toLocaleString()})</span>
                </button>
              </div>
            )}

            {/* ========================================================================= */}
            {/* 3. SPLIT PAYMENT PANEL (CASH + ONLINE UPI QR) */}
            {/* ========================================================================= */}
            {paymentMode === 'Split' && (
              <div style={{
                background: 'var(--surface-primary)',
                border: '1.5px solid var(--accent-primary)',
                borderRadius: 'var(--radius-md)',
                padding: '1.15rem',
                marginBottom: '1.25rem'
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
                  <span style={{ fontWeight: 800, fontSize: '0.9rem', color: 'var(--accent-primary)' }}>
                    ⚡ Split Payment: Cash + Online UPI QR
                  </span>
                  <span className="mono-tag" style={{ background: 'var(--badge-bg)', color: 'var(--badge-text)' }}>
                    Total: ₹{grandTotal.toLocaleString()}
                  </span>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem', marginBottom: '0.85rem' }}>
                  <div>
                    <label className="input-label" style={{ fontWeight: 700, fontSize: '0.75rem' }}>
                      💵 Cash Portion (₹):
                    </label>
                    <input
                      type="number"
                      value={splitCashAmount}
                      onChange={(e) => {
                        const val = Math.max(0, Math.min(grandTotal, Number(e.target.value) || 0));
                        setSplitCashAmount(val);
                        setSplitUpiAmount(Math.max(0, grandTotal - val));
                      }}
                      className="input-field"
                      style={{ fontSize: '1rem', fontWeight: 800, fontFamily: 'var(--font-mono)' }}
                    />
                  </div>

                  <div>
                    <label className="input-label" style={{ fontWeight: 700, fontSize: '0.75rem' }}>
                      📱 Online UPI Balance (₹):
                    </label>
                    <input
                      type="number"
                      value={splitUpiAmount}
                      readOnly
                      className="input-field"
                      style={{ fontSize: '1rem', fontWeight: 800, fontFamily: 'var(--font-mono)', background: 'var(--surface-card)' }}
                    />
                  </div>
                </div>

                {/* Dynamic QR for Split UPI Amount */}
                {splitUpiAmount > 0 && (
                  <div style={{ textAlign: 'center', background: 'var(--surface-card)', padding: '0.85rem', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-color)', marginBottom: '0.85rem' }}>
                    <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginBottom: '0.4rem' }}>
                      Customer Scans QR for Remaining UPI Portion: <strong>₹{splitUpiAmount.toLocaleString()}</strong>
                    </div>
                    <div style={{ background: '#FFFFFF', padding: '0.5rem', borderRadius: 'var(--radius-sm)', display: 'inline-block', boxShadow: '0 2px 8px rgba(0,0,0,0.06)' }}>
                      <img
                        src={getUpiQrUrl(currentUpiAccount.upiId || 'alzino.bodhan@okhdfcbank', currentUpiAccount.accountName || shopConfig.name || 'ALZINO', splitUpiAmount, 'SPLIT')}
                        alt="Split UPI QR"
                        style={{ width: '140px', height: '140px', display: 'block', margin: '0 auto' }}
                      />
                    </div>
                    <div style={{ marginTop: '0.5rem' }}>
                      <input
                        type="text"
                        value={splitUpiTxnRef}
                        onChange={(e) => setSplitUpiTxnRef(e.target.value)}
                        placeholder="UPI UTR / Reference No. (e.g. 428190284910)"
                        className="input-field"
                        style={{ fontSize: '0.8rem', padding: '0.4rem 0.6rem', fontFamily: 'var(--font-mono)', width: '100%', maxWidth: '320px', margin: '0 auto' }}
                      />
                    </div>
                  </div>
                )}

                <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', background: 'var(--surface-card)', padding: '0.5rem 0.75rem', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-color)', marginBottom: '0.95rem', cursor: 'pointer', fontSize: '0.78rem' }}>
                  <input
                    type="checkbox"
                    checked={splitVerified}
                    onChange={(e) => setSplitVerified(e.target.checked)}
                    style={{ accentColor: 'var(--accent-primary)', width: '15px', height: '15px' }}
                  />
                  <span>
                    <strong>Verified:</strong> Received ₹{Number(splitCashAmount || 0).toLocaleString()} in cash and ₹{Number(splitUpiAmount || 0).toLocaleString()} via Online UPI
                  </span>
                </label>

                <button
                  type="button"
                  onClick={() => handleConfirmAndGenerateInvoice()}
                  className="btn-primary"
                  style={{ width: '100%', justifyContent: 'center', padding: '0.75rem', fontSize: '0.92rem' }}
                >
                  <CheckCircle2 size={18} />
                  <span>Payment Done · Create Invoice (₹{grandTotal.toLocaleString()})</span>
                </button>
              </div>
            )}

            {/* ========================================================================= */}
            {/* 4. MANUAL EMI FINANCING PANEL (BAJAJ, HDB, IDFC, TVS, CC EMI, IN-HOUSE) */}
            {/* ========================================================================= */}
            {paymentMode === 'EMI' && (
              <div style={{
                background: 'var(--surface-primary)',
                border: '1.5px solid var(--status-teal)',
                borderRadius: 'var(--radius-md)',
                padding: '1.15rem',
                marginBottom: '1.25rem'
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                    <Landmark size={16} color="var(--status-teal)" />
                    <span style={{ fontWeight: 800, fontSize: '0.95rem', color: 'var(--status-teal)' }}>
                      Consumer Durable / Smartphone EMI Finance
                    </span>
                  </div>
                  <span className="mono-tag" style={{ background: 'var(--status-teal-bg)', color: 'var(--status-teal)', fontWeight: 700 }}>
                    Total: ₹{grandTotal.toLocaleString()}
                  </span>
                </div>

                {/* Financier Selector */}
                <div style={{ marginBottom: '0.85rem' }}>
                  <label className="input-label" style={{ fontWeight: 700, fontSize: '0.76rem' }}>
                    Select Finance Partner / Loan Provider:
                  </label>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: '0.35rem', marginBottom: '0.45rem' }}>
                    {[
                      'Bajaj Finserv',
                      'HDB Financial Services',
                      'IDFC First Bank',
                      'TVS Credit',
                      'Home Credit / DMI',
                      'Credit Card EMI',
                      'Store In-House EMI',
                      'Other'
                    ].map(f => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => setEmiFinancier(f)}
                        style={{
                          padding: '0.35rem 0.5rem',
                          fontSize: '0.74rem',
                          fontWeight: emiFinancier === f ? 800 : 500,
                          borderRadius: 'var(--radius-sm)',
                          border: emiFinancier === f ? '1px solid var(--status-teal)' : '1px solid var(--border-color)',
                          background: emiFinancier === f ? 'var(--status-teal-bg)' : 'var(--surface-card)',
                          color: emiFinancier === f ? 'var(--status-teal)' : 'var(--text-primary)',
                          cursor: 'pointer',
                          textAlign: 'left'
                        }}
                      >
                        {f}
                      </button>
                    ))}
                  </div>

                  {emiFinancier === 'Other' && (
                    <input
                      type="text"
                      value={customFinancier}
                      onChange={(e) => setCustomFinancier(e.target.value)}
                      placeholder="Enter Custom Financier / Bank Name"
                      className="input-field"
                      style={{ fontSize: '0.82rem', padding: '0.4rem 0.6rem', marginTop: '0.3rem' }}
                    />
                  )}
                </div>

                {/* Down Payment & Loan Breakdown */}
                <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1fr', gap: '0.75rem', background: 'var(--surface-card)', padding: '0.85rem', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-color)', marginBottom: '0.85rem' }}>
                  <div>
                    <label className="input-label" style={{ fontWeight: 700, fontSize: '0.75rem' }}>
                      Upfront Down Payment Received (₹):
                    </label>
                    <input
                      type="number"
                      value={emiDownPayment}
                      onChange={(e) => setEmiDownPayment(Math.max(0, Math.min(grandTotal, Number(e.target.value) || 0)))}
                      placeholder="0 for Zero Down Payment"
                      className="input-field"
                      style={{ fontSize: '1rem', fontWeight: 800, fontFamily: 'var(--font-mono)' }}
                    />

                    {Number(emiDownPayment) > 0 && (
                      <div style={{ display: 'flex', gap: '0.35rem', marginTop: '0.4rem' }}>
                        {['Cash', 'UPI'].map(m => (
                          <button
                            key={m}
                            type="button"
                            onClick={() => setEmiDownPaymentMode(m)}
                            className="btn-secondary"
                            style={{
                              padding: '0.2rem 0.5rem',
                              fontSize: '0.72rem',
                              background: emiDownPaymentMode === m ? 'var(--badge-bg)' : 'transparent',
                              color: emiDownPaymentMode === m ? 'var(--badge-text)' : 'var(--text-secondary)'
                            }}
                          >
                            {m === 'Cash' ? '💵 Cash Down Payment' : '📱 UPI Down Payment'}
                          </button>
                        ))}
                      </div>
                    )}

                    {Number(emiDownPayment) > 0 && emiDownPaymentMode === 'UPI' && (
                      <div style={{ marginTop: '0.4rem', textAlign: 'center', background: '#FFFFFF', padding: '0.4rem', borderRadius: '4px' }}>
                        <img
                          src={getUpiQrUrl(currentUpiAccount.upiId || 'alzino.bodhan@okhdfcbank', currentUpiAccount.accountName || shopConfig.name || 'ALZINO', Number(emiDownPayment), 'DOWNPAY')}
                          alt="Down Payment QR"
                          style={{ width: '90px', height: '90px', display: 'block', margin: '0 auto' }}
                        />
                        <span style={{ fontSize: '0.65rem', color: '#111', fontWeight: 700 }}>Scan ₹{Number(emiDownPayment).toLocaleString()} DP</span>
                      </div>
                    )}
                  </div>

                  <div>
                    <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>Financed / Loan Balance:</div>
                    <div style={{ fontSize: '1.25rem', fontWeight: 900, color: 'var(--status-teal)', fontFamily: 'var(--font-mono)', marginTop: '0.15rem' }}>
                      ₹{emiLoanAmount.toLocaleString()}
                    </div>
                    <div style={{ fontSize: '0.68rem', color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
                      Disbursed by {emiFinancier === 'Other' ? (customFinancier || 'Financier') : emiFinancier}
                    </div>
                  </div>
                </div>

                {/* Tenure Selector & Monthly EMI */}
                <div style={{ marginBottom: '0.85rem' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.35rem' }}>
                    <label className="input-label" style={{ fontWeight: 700, fontSize: '0.75rem', margin: 0 }}>
                      Loan Tenure Duration:
                    </label>
                    <span style={{ fontSize: '0.76rem', fontWeight: 800, color: 'var(--status-teal)', fontFamily: 'var(--font-mono)' }}>
                      EMI: ₹{Number(emiMonthlyAmount || 0).toLocaleString()} / month
                    </span>
                  </div>

                  <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', marginBottom: '0.5rem' }}>
                    {[3, 6, 8, 9, 10, 12, 18, 24].map(months => (
                      <button
                        key={months}
                        type="button"
                        onClick={() => setEmiTenureMonths(months)}
                        style={{
                          padding: '0.3rem 0.55rem',
                          fontSize: '0.74rem',
                          fontWeight: emiTenureMonths === months ? 800 : 500,
                          borderRadius: 'var(--radius-sm)',
                          border: emiTenureMonths === months ? '1px solid var(--status-teal)' : '1px solid var(--border-color)',
                          background: emiTenureMonths === months ? 'var(--status-teal-bg)' : 'transparent',
                          color: emiTenureMonths === months ? 'var(--status-teal)' : 'var(--text-secondary)',
                          cursor: 'pointer'
                        }}
                      >
                        {months}M
                      </button>
                    ))}
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem' }}>
                    <div>
                      <label className="input-label" style={{ fontSize: '0.72rem' }}>Monthly Installment (₹/mo):</label>
                      <input
                        type="number"
                        value={emiMonthlyAmount}
                        onChange={(e) => setEmiMonthlyAmount(Number(e.target.value) || 0)}
                        className="input-field"
                        style={{ fontSize: '0.85rem', fontWeight: 700, fontFamily: 'var(--font-mono)' }}
                      />
                    </div>
                    <div>
                      <label className="input-label" style={{ fontSize: '0.72rem' }}>DO / Approval No. *:</label>
                      <input
                        type="text"
                        value={emiApprovalCode}
                        onChange={(e) => setEmiApprovalCode(e.target.value)}
                        placeholder="e.g. DO-982142 / Loan Ref"
                        className="input-field"
                        style={{ fontSize: '0.85rem', fontWeight: 700, fontFamily: 'var(--font-mono)' }}
                      />
                    </div>
                  </div>
                </div>

                {/* Verification Checkbox */}
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', background: 'var(--surface-card)', padding: '0.5rem 0.75rem', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-color)', marginBottom: '0.95rem', cursor: 'pointer', fontSize: '0.78rem' }}>
                  <input
                    type="checkbox"
                    checked={emiVerified}
                    onChange={(e) => setEmiVerified(e.target.checked)}
                    style={{ accentColor: 'var(--status-teal)', width: '15px', height: '15px' }}
                  />
                  <span>
                    <strong>Verified:</strong> EMI Loan Sanctioned & Delivery Order (DO) confirmed on partner terminal
                  </span>
                </label>

                <button
                  type="button"
                  onClick={() => handleConfirmAndGenerateInvoice()}
                  className="btn-primary"
                  style={{ width: '100%', justifyContent: 'center', padding: '0.75rem', fontSize: '0.92rem', background: 'var(--status-teal)', borderColor: 'var(--status-teal)', color: '#FFFFFF' }}
                >
                  <CheckCircle2 size={18} />
                  <span>Payment Done · Create Invoice (DP: ₹{Number(emiDownPayment || 0).toLocaleString()} | Loan: ₹{emiLoanAmount.toLocaleString()})</span>
                </button>
              </div>
            )}

            {/* ========================================================================= */}
            {/* 5. CARD PAYMENT PANEL */}
            {/* ========================================================================= */}
            {paymentMode === 'Card' && (
              <div style={{
                background: 'var(--surface-primary)',
                border: '1.5px solid var(--border-color)',
                borderRadius: 'var(--radius-md)',
                padding: '1.15rem',
                marginBottom: '1.25rem'
              }}>
                <div style={{ fontWeight: 800, fontSize: '0.9rem', marginBottom: '0.5rem' }}>
                  💳 Card Terminal / POS Machine Swipe
                </div>
                <p style={{ margin: '0 0 0.85rem 0', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                  Swipe / Tap credit or debit card for ₹{grandTotal.toLocaleString()} on physical EDC terminal.
                </p>

                <div style={{ marginBottom: '0.85rem' }}>
                  <label className="input-label">Card terminal approval / transaction ID (required):</label>
                  <input
                    type="text"
                    value={cardAuthCode}
                    onChange={(e) => setCardAuthCode(e.target.value)}
                    placeholder="e.g. AUTH-88219"
                    className="input-field"
                    style={{ fontSize: '0.85rem', fontFamily: 'var(--font-mono)' }}
                  />
                </div>

                <button
                  type="button"
                  onClick={() => handleConfirmAndGenerateInvoice()}
                  disabled={!cardAuthCode.trim()}
                  className="btn-primary"
                  style={{ width: '100%', justifyContent: 'center', padding: '0.75rem', fontSize: '0.92rem' }}
                >
                  <CheckCircle2 size={18} />
                  <span>Payment Done · Create Invoice (₹{grandTotal.toLocaleString()})</span>
                </button>
              </div>
            )}

            {/* ========================================================================= */}
            {/* 6. KHATA CREDIT SALE PANEL */}
            {/* ========================================================================= */}
            {paymentMode === 'Khata' && (
              <div style={{
                background: 'var(--surface-primary)',
                border: '1.5px solid var(--status-amber)',
                borderRadius: 'var(--radius-md)',
                padding: '1.15rem',
                marginBottom: '1.25rem'
              }}>
                <div style={{ fontWeight: 800, fontSize: '0.9rem', color: 'var(--status-amber)', marginBottom: '0.5rem' }}>
                  📒 Customer Credit / Khata Sale Authorization
                </div>
                <p style={{ margin: '0 0 0.85rem 0', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                  This bill of <strong>₹{grandTotal.toLocaleString()}</strong> will be added to customer's ledger due balance.
                </p>

                <div style={{
                  background: 'var(--surface-card)',
                  padding: '0.65rem 0.85rem',
                  borderRadius: 'var(--radius-sm)',
                  marginBottom: '1rem',
                  fontSize: '0.82rem'
                }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.25rem' }}>
                    <span>Customer Name:</span>
                    <strong>{customerName || 'Customer'}</strong>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.25rem' }}>
                    <span>Phone:</span>
                    <strong>{customerPhone || 'Not specified'}</strong>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--status-red)' }}>
                    <span>Amount to be Added to Khata:</span>
                    <strong>₹{grandTotal.toLocaleString()}</strong>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => handleConfirmAndGenerateInvoice()}
                  className="btn-primary"
                  style={{ width: '100%', justifyContent: 'center', padding: '0.75rem', fontSize: '0.92rem', background: 'var(--status-amber)', borderColor: 'var(--status-amber)', color: '#000' }}
                >
                  <CheckCircle2 size={18} />
                  <span>Confirm Khata · Create Invoice (₹{grandTotal.toLocaleString()})</span>
                </button>
              </div>
            )}

            {paymentMode === 'Advance' && (
              <div style={{ background: 'var(--surface-primary)', border: '1.5px solid var(--accent-primary)', borderRadius: 'var(--radius-md)', padding: '1.15rem', marginBottom: '1.25rem' }}>
                <div style={{ fontWeight: 800, fontSize: '0.9rem', marginBottom: '0.5rem' }}>Receive an advance payment</div>
                <p style={{ margin: '0 0 0.8rem', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>Create an invoice for this sale now. The remaining amount will stay due on the invoice for later collection.</p>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '0.6rem', alignItems: 'end' }}>
                  <label className="input-label">Advance received<input className="input-field" type="number" min="1" max={Math.max(0, grandTotal - 1)} step="0.01" value={advancePaymentAmount} onChange={event => setAdvancePaymentAmount(event.target.value)} placeholder="Amount received" /></label>
                  <label className="input-label">Method<select className="input-field" value={advancePaymentMethod} onChange={event => setAdvancePaymentMethod(event.target.value)}><option>Cash</option><option>UPI</option><option>Card</option></select></label>
                  {advancePaymentMethod !== 'Cash' && <label className="input-label">Transaction / approval reference<input className="input-field" value={advancePaymentReference} onChange={event => setAdvancePaymentReference(event.target.value)} placeholder="Enter reference" /></label>}
                  <label style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.8rem', padding: '0.5rem 0' }}><input type="checkbox" checked={advancePaymentConfirmed} onChange={event => setAdvancePaymentConfirmed(event.target.checked)} /> I confirm this advance was received</label>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', margin: '0.75rem 0', fontSize: '0.84rem' }}><span>Bill total: ₹{grandTotal.toLocaleString()}</span><strong style={{ color: 'var(--status-red)' }}>Remaining due: ₹{Math.max(0, grandTotal - (Number(advancePaymentAmount) || 0)).toLocaleString()}</strong></div>
                <button type="button" onClick={handleConfirmAndGenerateInvoice} disabled={!advancePaymentConfirmed || !Number(advancePaymentAmount)} className="btn-primary" style={{ width: '100%', justifyContent: 'center', padding: '0.75rem' }}><CheckCircle2 size={18} /><span>Confirm Advance · Create Invoice</span></button>
              </div>
            )}

            {/* Security Guarantee Note */}
            <div style={{
              background: 'rgba(59, 130, 246, 0.05)',
              border: '1px solid var(--border-accent)',
              borderRadius: 'var(--radius-sm)',
              padding: '0.65rem 0.85rem',
              fontSize: '0.74rem',
              color: 'var(--text-secondary)',
              display: 'flex',
              alignItems: 'center',
              gap: '0.5rem'
            }}>
              <ShieldCheck size={16} color="var(--accent-primary)" />
              <span>
                <strong>Store Counter Safeguard Active:</strong> Real-time inventory deduction and sequential invoice numbers trigger only after payment verification above.
              </span>
            </div>

          </div>
        </div>
      )}

      {/* Sale Completed Modal */}
      {showCheckoutModal && completedInvoice && (
        <div className="drawer-overlay" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem', zIndex: 3000 }}>
          <div className="illoca-card animate-fade-in" style={{ maxWidth: '480px', width: '100%', padding: '1.5rem', background: 'var(--surface-primary)' }}>
            
            <div style={{ textAlign: 'center', marginBottom: '1.25rem' }}>
              <div style={{ 
                width: '54px', 
                height: '54px', 
                background: 'var(--status-green-bg)', 
                color: 'var(--status-green)', 
                borderRadius: '50%', 
                display: 'flex', 
                alignItems: 'center', 
                justifyContent: 'center', 
                margin: '0 auto 0.75rem' 
              }}>
                <CheckCircle2 size={32} />
              </div>
              <h2 style={{ fontSize: '1.4rem', marginBottom: '0.25rem' }}>
                {completedInvoices.length > 1 ? 'Bills completed' : (completedInvoice.isNonGst ? 'Non-GST bill completed' : 'GST bill completed')}
              </h2>
              {completedInvoices.map(invoice => <div key={invoice.invoiceNo} className="mono-tag" style={{ fontSize: '0.8rem', margin: '0.15rem' }}>{invoice.isNonGst ? 'Non-GST' : 'GST'} · {invoice.invoiceNo} · ₹{Number(invoice.grandTotal || 0).toLocaleString('en-IN')}</div>)}
            </div>

            {/* Quick Bill Details */}
            <div style={{ 
              background: 'var(--surface-card)', 
              padding: '0.85rem', 
              borderRadius: 'var(--radius-sm)', 
              border: '1px solid var(--border-color)',
              marginBottom: '1.25rem',
              fontSize: '0.88rem'
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.35rem' }}>
                <span style={{ color: 'var(--text-secondary)' }}>Format:</span>
                <span className="mono-tag" style={{
                  background: completedInvoice.isNonGst ? 'var(--status-amber-bg)' : 'var(--status-green-bg)',
                  color: completedInvoice.isNonGst ? 'var(--status-amber)' : 'var(--status-green)'
                }}>
                  {completedInvoices.length > 1 ? 'Separate GST and Non-GST bills' : (completedInvoice.isNonGst ? 'Non-GST' : 'GST')}
                </span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.35rem' }}>
                <span style={{ color: 'var(--text-secondary)' }}>Customer:</span>
                <span style={{ fontWeight: 600 }}>{completedInvoice.customerName} {completedInvoice.customerPhone && `(${completedInvoice.customerPhone})`}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.35rem' }}>
                <span style={{ color: 'var(--text-secondary)' }}>Payment Mode:</span>
                <span className="mono-tag">{completedInvoice.paymentMode}</span>
              </div>
              
              {/* EMI Details Spotlight */}
              {completedInvoice.emiDetails && (
                <div style={{ background: 'var(--status-teal-bg)', color: 'var(--status-teal)', padding: '0.55rem 0.75rem', borderRadius: 'var(--radius-sm)', margin: '0.45rem 0', fontSize: '0.78rem' }}>
                  <div style={{ fontWeight: 800, marginBottom: '0.15rem' }}>
                    🏷️ EMI Financed by {completedInvoice.emiDetails.financier}
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.74rem' }}>
                    <span>Down Payment: ₹{Number(completedInvoice.emiDetails.downPayment || 0).toLocaleString()}</span>
                    <span>Loan: ₹{Number(completedInvoice.emiDetails.loanAmount || 0).toLocaleString()}</span>
                  </div>
                  <div style={{ fontSize: '0.72rem', marginTop: '0.15rem' }}>
                    Tenure: {completedInvoice.emiDetails.tenureMonths} Months @ ₹{Number(completedInvoice.emiDetails.monthlyEmi || 0).toLocaleString()} / mo
                    {completedInvoice.emiDetails.approvalCode && ` • DO: ${completedInvoice.emiDetails.approvalCode}`}
                  </div>
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.35rem' }}>
                <span style={{ color: 'var(--text-secondary)' }}>Amount Paid:</span>
                <span style={{ fontWeight: 800, color: 'var(--accent-primary)', fontSize: '1.05rem', fontFamily: 'var(--font-mono)' }}>
                  ₹{completedInvoices.reduce((sum, invoice) => sum + Number(invoice.paidAmount || 0), 0).toLocaleString()}
                </span>
              </div>
              {completedInvoices.some(invoice => invoice.khataDue > 0) && (
                <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--status-red)' }}>
                  <span>Added to Khata (Due):</span>
                  <span style={{ fontWeight: 700, fontFamily: 'var(--font-mono)' }}>₹{completedInvoices.reduce((sum, invoice) => sum + Number(invoice.khataDue || 0), 0).toLocaleString()}</span>
                </div>
              )}
            </div>

            {/* Action Buttons: 3" Thermal vs A4 GST Invoice vs Edit */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
              <button
                onClick={() => {
                  setShowCheckoutModal(false);
                  completedInvoices.forEach(invoice => onPrintInvoice(invoice, 'thermal'));
                }}
                className="btn-primary"
                style={{ width: '100%', justifyContent: 'center', padding: '0.75rem' }}
              >
                <Printer size={18} />
                <span>Print 80mm {completedInvoices.length > 1 ? 'both bills' : (completedInvoice.isNonGst ? 'cash memo' : 'receipt')}</span>
              </button>

              <button
                onClick={() => {
                  setShowCheckoutModal(false);
                  completedInvoices.forEach(invoice => onPrintInvoice(invoice, 'thermal-58'));
                }}
                className="btn-secondary"
                style={{ width: '100%', justifyContent: 'center', padding: '0.65rem' }}
              >
                <Printer size={16} />
                <span>Print 58mm {completedInvoices.length > 1 ? 'both bills' : 'receipt'}</span>
              </button>

              <button
                onClick={() => {
                  setShowCheckoutModal(false);
                  completedInvoices.forEach(invoice => onPrintInvoice(invoice, 'a4'));
                }}
                className="btn-secondary"
                style={{ width: '100%', justifyContent: 'center', padding: '0.75rem', borderColor: 'var(--border-accent)' }}
              >
                <FileText size={18} color="var(--accent-primary)" />
                <span>Print A4 {completedInvoices.length > 1 ? 'both bills' : (completedInvoice.isNonGst ? 'cash memo' : 'GST invoice')}</span>
              </button>

              {/* Edit Invoice Button */}
              {completedInvoices.length === 1 && <button
                onClick={() => {
                  setShowCheckoutModal(false);
                  handleOpenEditInvoice(completedInvoice);
                }}
                className="btn-secondary"
                style={{ width: '100%', justifyContent: 'center', padding: '0.6rem', color: 'var(--accent-primary)' }}
              >
                <Edit2 size={15} />
                <span>✏️ Edit Customer / Price / Warranty on this Bill</span>
              </button>}

              {completedInvoices.length === 1 && completedInvoice && (
                <button
                  type="button"
                  onClick={() => openWhatsAppInvoice(completedInvoice, shopConfig)}
                  className="btn-secondary"
                  style={{ width: '100%', justifyContent: 'center', padding: '0.6rem', color: '#10B981', fontWeight: 700 }}
                >
                  <Share2 size={16} />
                  <span>Send Itemized WhatsApp Invoice with Warranty</span>
                </button>
              )}

              <button
                onClick={() => setShowCheckoutModal(false)}
                className="btn-outline"
                style={{ width: '100%', marginTop: '0.35rem' }}
              >
                Done / Next Sale
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Mobile / Webcam Barcode Scanner for POS Billing */}
      {showPosCameraScanner && (
        <Suspense fallback={null}>
        <CameraBarcodeScannerModal
          isOpen={showPosCameraScanner}
          onClose={() => setShowPosCameraScanner(false)}
          onScan={(scannedCode) => {
            handleProcessBarcodeScan(scannedCode);
          }}
          continuous
          title="POS Camera Barcode Scanner"
          description="Scan every unit barcode; matching items combine as quantities in the cart"
        />
        </Suspense>
      )}

    </div>
  );
}

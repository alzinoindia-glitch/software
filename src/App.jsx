import React, { lazy, Suspense, useState, useEffect, useCallback, useRef } from 'react';
import Header from './components/Header';
const ExecutiveDashboard = lazy(() => import('./components/ExecutiveDashboard'));
const PosBilling = lazy(() => import('./components/PosBilling'));
const UsedMobileModule = lazy(() => import('./components/UsedMobileModule'));
const RepairLab = lazy(() => import('./components/RepairLab'));
const InventoryManager = lazy(() => import('./components/InventoryManager'));
const BarcodeGenerator = lazy(() => import('./components/BarcodeGenerator'));
const CustomerKhata = lazy(() => import('./components/CustomerKhata'));
const ExpenseSupplier = lazy(() => import('./components/ExpenseSupplier'));
const AnalyticsReports = lazy(() => import('./components/AnalyticsReports'));
const InvoicesHub = lazy(() => import('./components/InvoicesHub'));
const ReturnsManager = lazy(() => import('./components/ReturnsManager'));
const SettingsBackup = lazy(() => import('./components/SettingsBackup'));
const IllocaPulloutDrawer = lazy(() => import('./components/IllocaPulloutDrawer'));
const UniversalSearchModal = lazy(() => import('./components/UniversalSearchModal'));
const PrintTemplates = lazy(() => import('./components/PrintTemplates'));
import AdminAuthModal from './components/AdminAuthModal';
import PinAccessModal from './components/PinAccessModal';
import { getAuthenticatorIdentity, needsAuthenticatorLogin } from './utils/authenticatorSession';
const CustomerStorefront = lazy(() => import('./components/CustomerStorefront'));
const ProductScanDetailsModal = lazy(() => import('./components/ProductScanDetailsModal'));
import { findProductFromScan, STANDARD_PRODUCT_TERMS_PRESETS, normalizeProductTerms } from './utils/productTerms';
import { applyCustomTaxonomy, applyCustomTechnicians, getCustomTaxonomy, getCustomTechnicians } from './utils/customTaxonomy';
import { mergeCloudPayloads } from './utils/mergeCloudPayloads';
import { recoverSupplierProfilesFromInventory } from './utils/supplierIdentity';
import { autoMapHistoricalSupplierBillLines, recoverUnlinkedHistoricalSupplierLines } from './utils/supplierHistoryMapping';
import { getCloudSyncMessage } from './utils/cloudSyncMessages';
import { loadCloudRecoveryDrafts, persistCloudRecoveryDraftWithFallback } from './utils/cloudRecovery';
import { saveToSsdIndexedDb } from './utils/syncAndStorageEngine';
import { 
  pullAllFromCloud, 
  pushCollectionToCloud, 
  subscribeRealtimeSync,
  resolveCloudConflict,
  syncPublishedCatalog,
  retryPendingCloudWrites,
} from './utils/cloudSyncService';
import {
  defaultShopConfig,
  initialInventory,
  initialUsedPurchases,
  initialRepairJobs,
  initialCustomers,
  initialSuppliers,
  initialExpenses,
  initialInvoices,
  initialWarrantyClaims,
  getStorageData,
  setStorageData,
  purgeDemoRecords
} from './data/initialData';

const OFFICIAL_INSTAGRAM_URL = 'https://instagram.com/alzino.shop?rpxt=MXJscnloZGEyMmhiNw%3D%3D&utm_source=qr';
const LEGACY_INSTAGRAM_URL = 'https://instagram.com/alzino.bodhan';
const PRODUCT_POLICY_CLEANUP_VERSION = 1;

function removeDefaultProductPolicies(inventory) {
  const defaultPolicyText = new Set(STANDARD_PRODUCT_TERMS_PRESETS.map(preset => preset.text));
  let changed = false;
  const updated = inventory.map(item => {
    const sourceTerms = item.termsAndConditions ?? item.terms;
    const existingTerms = normalizeProductTerms(sourceTerms);
    const termsAndConditions = existingTerms.filter(term => !defaultPolicyText.has(term));
    const hadLegacyTerms = Object.prototype.hasOwnProperty.call(item, 'terms');
    const legacyTerms = hadLegacyTerms ? normalizeProductTerms(item.terms).filter(term => !defaultPolicyText.has(term)) : undefined;
    const termsChanged = termsAndConditions.length !== existingTerms.length ||
      (hadLegacyTerms && legacyTerms.length !== normalizeProductTerms(item.terms).length);
    if (!termsChanged) return item;
    changed = true;
    return {
      ...item,
      termsAndConditions,
      ...(hadLegacyTerms ? { terms: legacyTerms } : {}),
    };
  });
  return changed ? updated : inventory;
}

function normalizeShopConfig(config = {}) {
  const updated = { ...config };
  if (!updated.instagramUrl || updated.instagramUrl === LEGACY_INSTAGRAM_URL) {
    updated.instagram = '@alzino.shop';
    updated.instagramUrl = OFFICIAL_INSTAGRAM_URL;
  }
  return updated;
}

// Parse active portal and tab from URL path and domain
export function parseRoute() {
  if (typeof window === 'undefined') {
    return { portal: 'customer', role: 'customer', tab: 'storefront' };
  }
  const host = (window.location.hostname || '').toLowerCase();
  let path = (window.location.pathname || '/').replace(/\\/g, '/').toLowerCase();

  // 1. Domain detection for alzino.shop
  if (host === 'alzino.shop' || host.endsWith('.alzino.shop')) {
    if (path.startsWith('/admin')) {
      const sub = path.replace(/^\/admin\/?/, '').trim();
      const tab = sub || 'dashboard';
      return { portal: 'admin', role: 'admin', tab };
    }
    if (path.startsWith('/cashier')) {
      const sub = path.replace(/^\/cashier\/?/, '').trim();
      return { portal: 'cashier', role: 'cashier', tab: sub || 'pos' };
    }
    return { portal: 'customer', role: 'customer', tab: 'storefront' };
  }

  // 2. Direct /admin or /admin/customers path
  if (path.startsWith('/admin')) {
    const sub = path.replace(/^\/admin\/?/, '').trim();
    const tab = sub || 'dashboard';
    return { portal: 'admin', role: 'admin', tab };
  }

  // 3. Direct /cashier path
  if (path.startsWith('/cashier')) {
    const sub = path.replace(/^\/cashier\/?/, '').trim();
    return { portal: 'cashier', role: 'cashier', tab: sub || 'pos' };
  }

  // 4. Default: Customer portal (alzino.shop)
  return { portal: 'customer', role: 'customer', tab: 'storefront' };
}

export default function App() {
  const initialRoute = parseRoute();
  useEffect(() => {
    const body = document.body;
    const html = document.documentElement;
    let previousStyles = null;
    let lockedScrollY = 0;

    const syncPageLock = () => {
      // The POS checkout modal can remain mounted behind the invoice preview.
      // Release the fixed-body modal lock before opening the native print view.
      if (body.classList.contains('print-document-mode')) {
        if (!previousStyles) return;
        body.style.overflow = previousStyles.bodyOverflow;
        body.style.position = previousStyles.bodyPosition;
        body.style.top = previousStyles.bodyTop;
        body.style.width = previousStyles.bodyWidth;
        html.style.overflow = previousStyles.htmlOverflow;
        previousStyles = null;
        window.scrollTo(0, lockedScrollY);
        return;
      }
      const hasOpenOverlay = [...document.querySelectorAll('.drawer-overlay, .modal-backdrop')].some((overlay) => {
        const style = window.getComputedStyle(overlay);
        return style.display !== 'none' && style.visibility !== 'hidden';
      });

      if (hasOpenOverlay && !previousStyles) {
        lockedScrollY = window.scrollY;
        previousStyles = {
          bodyOverflow: body.style.overflow,
          bodyPosition: body.style.position,
          bodyTop: body.style.top,
          bodyWidth: body.style.width,
          htmlOverflow: html.style.overflow,
        };
        body.style.overflow = 'hidden';
        body.style.position = 'fixed';
        body.style.top = `-${lockedScrollY}px`;
        body.style.width = '100%';
        html.style.overflow = 'hidden';
      } else if (!hasOpenOverlay && previousStyles) {
        body.style.overflow = previousStyles.bodyOverflow;
        body.style.position = previousStyles.bodyPosition;
        body.style.top = previousStyles.bodyTop;
        body.style.width = previousStyles.bodyWidth;
        html.style.overflow = previousStyles.htmlOverflow;
        previousStyles = null;
        window.scrollTo(0, lockedScrollY);
      }
    };

    syncPageLock();
    const observer = new MutationObserver(syncPageLock);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] });
    return () => {
      observer.disconnect();
      if (!previousStyles) return;
      body.style.overflow = previousStyles.bodyOverflow;
      body.style.position = previousStyles.bodyPosition;
      body.style.top = previousStyles.bodyTop;
      body.style.width = previousStyles.bodyWidth;
      html.style.overflow = previousStyles.htmlOverflow;
      window.scrollTo(0, lockedScrollY);
    };
  }, []);

  // Portal Mode ('customer' | 'admin' | 'cashier')
  const [portal, setPortal] = useState(() => initialRoute.portal);
  // Theme State
  const [theme, setTheme] = useState(() => getStorageData('THEME', 'cream')); // cream | dark
  // Role Mode ('admin' | 'cashier')
  const [role, setRole] = useState(() => initialRoute.role !== 'customer' ? initialRoute.role : getStorageData('ROLE', 'admin'));
  const [isAdminAuthModalOpen, setIsAdminAuthModalOpen] = useState(() => initialRoute.portal === 'admin' && needsAuthenticatorLogin('admin'));
  const [isCashierAuthOpen, setIsCashierAuthOpen] = useState(() => initialRoute.portal === 'cashier' && needsAuthenticatorLogin('cashier'));
  const [cloudHydrated, setCloudHydrated] = useState(false);
  const [cloudHydrationPending, setCloudHydrationPending] = useState(false);
  const [cloudSyncStatus, setCloudSyncStatus] = useState({});
  const [isOnline, setIsOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine !== false);
  const [customOptionsRevision, setCustomOptionsRevision] = useState(0);
  const [cloudRecoveryDrafts, setCloudRecoveryDrafts] = useState(() => {
    try {
      return Object.keys(localStorage)
        .filter(key => key.startsWith('ALZINO_ERP_SYNC_RECOVERY_'))
        .map(key => {
          try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
        })
        .filter(draft => draft?.key && draft?.payload != null);
    } catch {
      return [];
    }
  });
  const localRecoveryTimer = useRef(null);
  useEffect(() => {
    let active = true;
    loadCloudRecoveryDrafts().then(drafts => {
      if (active && drafts.length) setCloudRecoveryDrafts(current => [...new Map([...current, ...drafts].map(draft => [draft.storageKey, draft])).values()]);
    });
    return () => { active = false; };
  }, []);
  const [productPolicyCleanupReady, setProductPolicyCleanupReady] = useState(false);
  const [cashierTargetPath, setCashierTargetPath] = useState(() => window.location.pathname);
  const [activeTab, setActiveTab] = useState(() => initialRoute.tab !== 'storefront' ? initialRoute.tab : 'dashboard');

  useEffect(() => {
    const markCustomOptionsChanged = () => setCustomOptionsRevision(revision => revision + 1);
    window.addEventListener('alzino:taxonomy-updated', markCustomOptionsChanged);
    window.addEventListener('alzino:technicians-updated', markCustomOptionsChanged);
    return () => {
      window.removeEventListener('alzino:taxonomy-updated', markCustomOptionsChanged);
      window.removeEventListener('alzino:technicians-updated', markCustomOptionsChanged);
    };
  }, []);

  // Keep browser titles and share metadata aligned with the active portal.
  // The static HTML defaults to the public storefront for link preview crawlers.
  useEffect(() => {
    const isInternalPortal = portal === 'admin' || portal === 'cashier';
    const title = isInternalPortal
      ? 'ALZINO Retail ERP | Bodhan, Telangana'
      : 'ALZINO Mobiles & Home Appliances – Official Store in Bodhan';
    const description = isInternalPortal
      ? 'ALZINO retail ERP system for inventory, billing, repairs, and store operations.'
      : 'New smartphones, accessories and home appliances arrive daily at ALZINO, Bodhan. Official sales, service and accessories.';
    document.title = title;

    const setMeta = (selector, attribute, value, content) => {
      let element = document.head.querySelector(selector);
      if (!element) {
        element = document.createElement('meta');
        element.setAttribute(attribute, value);
        document.head.appendChild(element);
      }
      element.content = content;
    };

    setMeta('meta[name="description"]', 'name', 'description', description);
    setMeta('meta[property="og:site_name"]', 'property', 'og:site_name', isInternalPortal ? 'ALZINO Retail ERP' : 'ALZINO Mobiles & Home Appliances');
    setMeta('meta[property="og:title"]', 'property', 'og:title', title);
    setMeta('meta[property="og:description"]', 'property', 'og:description', description);
    setMeta('meta[property="og:url"]', 'property', 'og:url', window.location.href);
    setMeta('meta[name="twitter:title"]', 'name', 'twitter:title', title);
    setMeta('meta[name="twitter:description"]', 'name', 'twitter:description', description);
  }, [portal]);

  const [shopConfig, setShopConfig] = useState(() => {
    const cfg = getStorageData('SHOP_CONFIG', defaultShopConfig);
    const updated = normalizeShopConfig(cfg);
    updated.address = 'Old Bus Stand, Bodhan, Nizamabad, Telangana – 503185';
    // Update store contact & WhatsApp enquiry number to client's 9121212292
    if (!updated.whatsappNumber || updated.whatsappNumber.includes('98490') || updated.phone?.includes('98490')) {
      updated.phone = '+91 91212 12292';
      updated.whatsappNumber = '+91 91212 12292';
      updated.whatsappUrl = 'https://wa.me/919121212292';
    }
    // Keep the storefront's Locate Us links pointed at the official Google Maps listing.
    updated.mapsUrl = 'https://share.google/qAioj2tx1S9nvzmwX';
    return updated;
  });

  useEffect(() => {
    const officialAddress = 'Old Bus Stand, Bodhan, Nizamabad, Telangana – 503185';
    if (shopConfig.address !== officialAddress) setShopConfig(previous => ({ ...previous, address: officialAddress }));
  }, [shopConfig.address]);

  const [inventory, setInventory] = useState(() => getStorageData('INVENTORY', initialInventory));
  const [usedPurchases, setUsedPurchases] = useState(() => getStorageData('USED_PURCHASES', initialUsedPurchases));
  const [repairJobs, setRepairJobs] = useState(() => getStorageData('REPAIR_JOBS', initialRepairJobs));
  const [customers, setCustomers] = useState(() => getStorageData('CUSTOMERS', initialCustomers));
  const [suppliers, setSuppliers] = useState(() => getStorageData('SUPPLIERS', initialSuppliers));
  const [expenses, setExpenses] = useState(() => getStorageData('EXPENSES', initialExpenses));
  const [invoices, setInvoices] = useState(() => getStorageData('INVOICES', initialInvoices));
  const [warrantyClaims, setWarrantyClaims] = useState(() => getStorageData('WARRANTY_CLAIMS', initialWarrantyClaims));

  // Modals & Drawers
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [isPulloutOpen, setIsPulloutOpen] = useState(false);
  const [selectedItemForBarcode, setSelectedItemForBarcode] = useState(null);
  const [scannedProductModal, setScannedProductModal] = useState(null);

  // Printing state
  const [printData, setPrintData] = useState(null);
  const [printMode, setPrintMode] = useState(''); // thermal | a4 | voucher | repair | barcodes

  // Synchronize Tab and URL Path
  const handleSelectTab = useCallback((tabId) => {
    const normTab = tabId;
    setActiveTab(normTab);
    if (portal === 'admin') {
      const url = normTab === 'dashboard' ? '/admin' : `/admin/${normTab}`;
      window.history.pushState(null, '', url);
    } else if (portal === 'cashier') {
      const url = normTab === 'pos' ? '/cashier' : `/cashier/${normTab}`;
      window.history.pushState(null, '', url);
    }
  }, [portal]);

  const handleNavigatePortal = (targetPath) => {
    const cleanPath = targetPath.replace(/\\/g, '/');
    if (cleanPath.startsWith('/cashier')) {
      setCashierTargetPath(cleanPath);
      setIsCashierAuthOpen(true);
      return;
    }
    if (cleanPath.startsWith('/admin') && role !== 'admin') {
      setIsAdminAuthModalOpen(true);
      return;
    }
    window.history.pushState(null, '', cleanPath);
    const r = parseRoute();
    setPortal(r.portal);
    if (r.portal === 'admin') {
      setRole('admin');
      setActiveTab(r.tab || 'dashboard');
    } else if (r.portal === 'cashier') {
      setRole('cashier');
      setActiveTab(r.tab || 'pos');
    } else {
      setRole('customer');
      setActiveTab('storefront');
    }
  };

  // Handle browser Back & Forward Navigation
  useEffect(() => {
    const onPopState = () => {
      const r = parseRoute();
      setPortal(r.portal);
      if (r.portal === 'admin') {
        // Back/forward between admin sections must not reopen the login gate
        // when the current tab still has a valid admin session. The login
        // modal clears session storage when it opens, so opening it on every
        // popstate made ordinary mobile navigation look like a logout.
        const hasAdminSession = getAuthenticatorIdentity()?.portal === 'admin';
        setIsAdminAuthModalOpen(!hasAdminSession);
        setIsCashierAuthOpen(false);
        setRole('admin');
        setActiveTab(r.tab || 'dashboard');
      } else if (r.portal === 'cashier') {
        const hasCashierSession = getAuthenticatorIdentity()?.portal === 'cashier';
        setCashierTargetPath(window.location.pathname);
        setIsCashierAuthOpen(!hasCashierSession);
        setIsAdminAuthModalOpen(false);
        setRole('cashier');
        setActiveTab(r.tab || 'pos');
      } else {
        setIsAdminAuthModalOpen(false);
        setIsCashierAuthOpen(false);
        setRole('customer');
        setActiveTab('storefront');
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Detect ?product=... or ?scan=... in URL when scanning physical QR sticker with smartphone camera
  useEffect(() => {
    if (typeof window === 'undefined' || portal === 'customer') return;
    try {
      const urlParams = new URLSearchParams(window.location.search);
      const scanCode = urlParams.get('product') || urlParams.get('scan') || urlParams.get('code');
      if (scanCode && inventory && inventory.length > 0) {
        const found = findProductFromScan(scanCode, inventory);
        if (found) {
          setScannedProductModal(found);
        }
      }
    } catch (err) {
      console.warn('Could not parse scan URL query params:', err);
    }
  }, [inventory, portal]);

  // Quick Bill Product (from Stock Lookup to POS)
  const [quickBillProduct, setQuickBillProduct] = useState(null);

  const handleQuickBill = (product) => {
    setQuickBillProduct(product);
    if (portal === 'customer') {
      handleNavigatePortal('/cashier');
    } else {
      handleSelectTab('pos');
    }
  };

  // Inventory targeted search term (when tapped from Low Stock alert)
  const [inventorySearchTerm, setInventorySearchTerm] = useState('');

  const handleOpenProductInventory = (product) => {
    setInventorySearchTerm(product.name || product.id || '');
    handleSelectTab('inventory');
    setIsPulloutOpen(false);
  };

  // Save to LocalStorage and sync to Cloud whenever state changes
  useEffect(() => { setStorageData('THEME', theme); }, [theme]);
  useEffect(() => { setStorageData('ROLE', role); }, [role]);
  useEffect(() => { 
    setStorageData('SHOP_CONFIG', shopConfig); 
    if (cloudHydrated && productPolicyCleanupReady) pushCollectionToCloud('SHOP_CONFIG', shopConfig);
  }, [shopConfig, cloudHydrated, productPolicyCleanupReady]);
  useEffect(() => { 
    setStorageData('INVENTORY', inventory); 
    if (cloudHydrated && productPolicyCleanupReady) {
      pushCollectionToCloud('INVENTORY', inventory);
      syncPublishedCatalog(inventory);
    }
  }, [inventory, cloudHydrated, productPolicyCleanupReady]);
  useEffect(() => { 
    setStorageData('USED_PURCHASES', usedPurchases); 
    if (cloudHydrated) pushCollectionToCloud('USED_PURCHASES', usedPurchases);
  }, [usedPurchases, cloudHydrated]);
  useEffect(() => { 
    setStorageData('REPAIR_JOBS', repairJobs); 
    if (cloudHydrated) pushCollectionToCloud('REPAIR_JOBS', repairJobs);
  }, [repairJobs, cloudHydrated]);
  useEffect(() => { 
    setStorageData('CUSTOMERS', customers); 
    if (cloudHydrated) pushCollectionToCloud('CUSTOMERS', customers);
  }, [customers, cloudHydrated]);
  useEffect(() => { 
    setStorageData('SUPPLIERS', suppliers); 
    if (cloudHydrated) pushCollectionToCloud('SUPPLIERS', suppliers);
  }, [suppliers, cloudHydrated]);

  // Reconcile saved supplier receipts only after the authoritative cloud
  // snapshot has loaded. Keeping this at the app level ensures the recovery
  // also runs when the admin opens inventory first, and avoids applying a
  // migration to temporary local starter data before cloud hydration.
  useEffect(() => {
    if (!cloudHydrated || role !== 'admin' || !inventory.length || !suppliers.length) return;
    const mapped = autoMapHistoricalSupplierBillLines({ inventory, suppliers });
    const recovered = recoverUnlinkedHistoricalSupplierLines({ inventory: mapped.inventory, suppliers: mapped.suppliers, invoices });
    if (!mapped.mappedCount && !recovered.createdCount && !recovered.linkedSalesCount && !recovered.stockAdjustedCount && !recovered.restoredSellingPriceCount) return;
    setInventory(recovered.inventory);
    setSuppliers(recovered.suppliers);
    if (recovered.linkedSalesCount) setInvoices(recovered.invoices);
  }, [cloudHydrated, role, inventory, suppliers, invoices]);

  // Supplier directory payloads can be lost independently of inventory. Keep
  // supplier names still referenced by stock visible in the directory and
  // product selectors, without inventing bill, payment, contact, or balance
  // data. The admin can then reconcile the profile from source documents.
  useEffect(() => {
    if (!cloudHydrated) return;
    const recovered = recoverSupplierProfilesFromInventory(suppliers, inventory);
    if (recovered.length) setSuppliers(previous => [...previous, ...recoverSupplierProfilesFromInventory(previous, inventory)]);
  }, [cloudHydrated, inventory, suppliers]);
  useEffect(() => { 
    setStorageData('EXPENSES', expenses); 
    if (cloudHydrated) pushCollectionToCloud('EXPENSES', expenses);
  }, [expenses, cloudHydrated]);
  useEffect(() => { 
    setStorageData('INVOICES', invoices); 
    if (cloudHydrated) pushCollectionToCloud('INVOICES', invoices);
  }, [invoices, cloudHydrated]);
  useEffect(() => { 
    setStorageData('WARRANTY_CLAIMS', warrantyClaims); 
    if (cloudHydrated) pushCollectionToCloud('WARRANTY_CLAIMS', warrantyClaims);
  }, [warrantyClaims, cloudHydrated]);

  // Keep a tenant-scoped IndexedDB recovery snapshot after a successful cloud
  // load. It can restore this shop's missing/corrupt localStorage on startup,
  // but can never seed one shop's data into another shop's browser session.
  useEffect(() => {
    if (!cloudHydrated) return undefined;
    const organizationId = getAuthenticatorIdentity()?.organizationId;
    if (!organizationId) return undefined;
    if (localRecoveryTimer.current) clearTimeout(localRecoveryTimer.current);
    const snapshot = {
      organizationId: String(organizationId),
      savedAt: new Date().toISOString(),
      domains: {
        SHOP_CONFIG: shopConfig,
        INVENTORY: inventory,
        USED_PURCHASES: usedPurchases,
        REPAIR_JOBS: repairJobs,
        CUSTOMERS: customers,
        SUPPLIERS: suppliers,
        EXPENSES: expenses,
        INVOICES: invoices,
        WARRANTY_CLAIMS: warrantyClaims,
        CUSTOM_TAXONOMY: getCustomTaxonomy(),
        CUSTOM_TECHNICIANS: getCustomTechnicians()
      }
    };
    localRecoveryTimer.current = setTimeout(() => {
      saveToSsdIndexedDb(`ALZINO_ERP_ORG_RECOVERY_${String(organizationId)}`, snapshot);
      localRecoveryTimer.current = null;
    }, 1500);
    return () => {
      if (localRecoveryTimer.current) clearTimeout(localRecoveryTimer.current);
      localRecoveryTimer.current = null;
    };
  }, [cloudHydrated, customOptionsRevision, shopConfig, inventory, usedPurchases, repairJobs, customers, suppliers, expenses, invoices, warrantyClaims]);

  useEffect(() => {
    if (!cloudHydrated) return;
    pushCollectionToCloud('CUSTOM_TAXONOMY', getCustomTaxonomy());
    pushCollectionToCloud('CUSTOM_TECHNICIANS', getCustomTechnicians());
  }, [cloudHydrated]);

  // Clear legacy auto-added preset policies once per shop, after cloud hydration.
  // The marker is shared in shopConfig so other devices do not clear policies
  // that an admin intentionally selects after this cleanup.
  useEffect(() => {
    if (!cloudHydrated) return;
    if (Number(shopConfig.productPolicyCleanupVersion) >= PRODUCT_POLICY_CLEANUP_VERSION) {
      setProductPolicyCleanupReady(true);
      return;
    }
    setInventory(current => removeDefaultProductPolicies(current));
    setShopConfig(current => ({ ...current, productPolicyCleanupVersion: PRODUCT_POLICY_CLEANUP_VERSION }));
    setProductPolicyCleanupReady(true);
  }, [cloudHydrated, shopConfig.productPolicyCleanupVersion]);

  // Initial Cloud Sync & Realtime multi-device subscription on mount
  useEffect(() => {
    if (portal === 'customer' || (portal === 'admin' && isAdminAuthModalOpen) || (portal === 'cashier' && isCashierAuthOpen)) {
      setCloudHydrated(false);
      setCloudHydrationPending(false);
      window.dispatchEvent(new CustomEvent('alzino-cloud-sync-status', { detail: { key: 'CLOUD', status: 'saved' } }));
      return undefined;
    }
    let cancelled = false;
    let hydrationGeneration = 0;
    let initialHydrationFinished = false;
    let resumeTimer = null;
    setCloudHydrated(false);
    setProductPolicyCleanupReady(false);
    const setters = {
      INVENTORY: setInventory,
      INVOICES: setInvoices,
      CUSTOMERS: setCustomers,
      REPAIR_JOBS: setRepairJobs,
      USED_PURCHASES: setUsedPurchases,
      SUPPLIERS: setSuppliers,
      EXPENSES: setExpenses,
      WARRANTY_CLAIMS: setWarrantyClaims,
      SHOP_CONFIG: config => setShopConfig(normalizeShopConfig(config)),
      CUSTOM_TAXONOMY: applyCustomTaxonomy,
      CUSTOM_TECHNICIANS: applyCustomTechnicians
    };
    const handleCloudConflict = async (event) => {
      const { key, localPayload, cloudPayload, conflictKey } = event.detail || {};
      if (!key || !setters[key]) return;
      const domain = key.replace(/_/g, '-').toLowerCase();
      const savedAt = new Date().toISOString();
      const recoveryKey = `ALZINO_ERP_SYNC_RECOVERY_${domain}_${Date.now()}`;
      const recoveryDraft = { key, payload: localPayload, savedAt, storageKey: recoveryKey };
      const savedRecoveryDraft = await persistCloudRecoveryDraftWithFallback(recoveryDraft);
      if (!savedRecoveryDraft) {
        window.dispatchEvent(new CustomEvent('alzino-cloud-sync-status', { detail: { key, status: 'paused', message: `Automatic cloud reconciliation is paused because this device could not save a recovery copy of ${key}. Your local data is still kept.` } }));
        return;
      }
      setCloudRecoveryDrafts(current => current.some(draft => draft.storageKey === savedRecoveryDraft.storageKey) ? current : [...current, savedRecoveryDraft]);
      const merged = mergeCloudPayloads(cloudPayload, localPayload);
      resolveCloudConflict(key);
      setters[key](merged);
      pushCollectionToCloud(key, merged);
      if (conflictKey) try { localStorage.removeItem(conflictKey); } catch {}
    };
    const handleRecoveryCopySaved = event => {
      const recoveryDraft = event.detail;
      if (!recoveryDraft?.storageKey) return;
      setCloudRecoveryDrafts(current => current.some(draft => draft.storageKey === recoveryDraft.storageKey)
        ? current
        : [...current, recoveryDraft]);
    };
    const handleTaxonomyUpdated = event => pushCollectionToCloud('CUSTOM_TAXONOMY', event.detail?.taxonomy || getCustomTaxonomy());
    const handleTechniciansUpdated = event => pushCollectionToCloud('CUSTOM_TECHNICIANS', event.detail?.technicians || getCustomTechnicians());
    const hydrateCloud = async () => {
      const attempt = ++hydrationGeneration;
      setCloudHydrated(false);
      setCloudHydrationPending(true);
      try {
        const result = await pullAllFromCloud(setters);
        if (cancelled || attempt !== hydrationGeneration) return;
        if (result.success || result.reason === 'Supabase is not configured.') {
          setCloudHydrated(true);
          window.dispatchEvent(new CustomEvent('alzino-cloud-sync-status', { detail: { key: 'CLOUD', status: 'saved' } }));
          return;
        }
        const message = result.error
          ? getCloudSyncMessage(result.error, { online: typeof navigator === 'undefined' || navigator.onLine !== false, operation: 'load' })
          : result.reason || 'Cloud data could not be loaded. Retry before editing store records.';
        window.dispatchEvent(new CustomEvent('alzino-cloud-sync-status', {
          detail: { key: 'CLOUD', status: result.error ? 'error' : 'paused', message, at: new Date().toISOString() }
        }));
      } catch (error) {
        if (cancelled || attempt !== hydrationGeneration) return;
        window.dispatchEvent(new CustomEvent('alzino-cloud-sync-status', {
          detail: { key: 'CLOUD', status: 'error', message: getCloudSyncMessage(error, { online: typeof navigator === 'undefined' || navigator.onLine !== false, operation: 'load' }), at: new Date().toISOString() }
        }));
      } finally {
        if (!cancelled && attempt === hydrationGeneration) {
          setCloudHydrationPending(false);
          initialHydrationFinished = true;
        }
      }
    };
    const retryCloudHydration = () => { hydrateCloud(); };
    const refreshWhenForeground = () => {
      if (document.visibilityState === 'hidden' || !initialHydrationFinished) return;
      if (resumeTimer) clearTimeout(resumeTimer);
      resumeTimer = setTimeout(async () => {
        if (cancelled || document.visibilityState === 'hidden') return;
        retryPendingCloudWrites();
        const result = await pullAllFromCloud(setters);
        if (!result.success && !cancelled) {
          window.dispatchEvent(new CustomEvent('alzino-cloud-sync-status', {
            detail: { key: 'CLOUD', status: 'paused', message: result.reason || (result.error ? getCloudSyncMessage(result.error, { online: typeof navigator === 'undefined' || navigator.onLine !== false, operation: 'load' }) : 'Waiting for cloud connection.'), at: new Date().toISOString() }
          }));
        }
      }, 250);
    };
    window.addEventListener('alzino-cloud-sync-conflict', handleCloudConflict);
    window.addEventListener('alzino-cloud-recovery-copy-saved', handleRecoveryCopySaved);
    window.addEventListener('alzino:taxonomy-updated', handleTaxonomyUpdated);
    window.addEventListener('alzino:technicians-updated', handleTechniciansUpdated);
    window.addEventListener('alzino-cloud-hydration-retry', retryCloudHydration);
    window.addEventListener('focus', refreshWhenForeground);
    document.addEventListener('visibilitychange', refreshWhenForeground);
    hydrateCloud();
    const unsubscribe = subscribeRealtimeSync(setters);
    return () => {
      cancelled = true;
      window.removeEventListener('alzino-cloud-sync-conflict', handleCloudConflict);
      window.removeEventListener('alzino-cloud-recovery-copy-saved', handleRecoveryCopySaved);
      window.removeEventListener('alzino:taxonomy-updated', handleTaxonomyUpdated);
      window.removeEventListener('alzino:technicians-updated', handleTechniciansUpdated);
      window.removeEventListener('alzino-cloud-hydration-retry', retryCloudHydration);
      window.removeEventListener('focus', refreshWhenForeground);
      document.removeEventListener('visibilitychange', refreshWhenForeground);
      if (resumeTimer) clearTimeout(resumeTimer);
      if (unsubscribe) unsubscribe();
    };
  }, [portal, isCashierAuthOpen, isAdminAuthModalOpen]);

  // Purge any residual demo data on mount
  useEffect(() => {
    setInventory(prev => purgeDemoRecords(prev));
    setInvoices(prev => purgeDemoRecords(prev));
    setRepairJobs(prev => purgeDemoRecords(prev));
    setCustomers(prev => purgeDemoRecords(prev));
    setUsedPurchases(prev => purgeDemoRecords(prev));
    setSuppliers(prev => purgeDemoRecords(prev));
    setExpenses(prev => purgeDemoRecords(prev));
    setWarrantyClaims(prev => purgeDemoRecords(prev));
  }, []);

  // Listen for storage events across tabs/windows on the same device
  useEffect(() => {
    const handleStorageChange = (e) => {
      if (!e.key || !e.newValue) return;
      try {
        if (e.key === 'ALZINO_ERP_INVENTORY') setInventory(JSON.parse(e.newValue));
        if (e.key === 'ALZINO_ERP_INVOICES') setInvoices(JSON.parse(e.newValue));
        if (e.key === 'ALZINO_ERP_CUSTOMERS') setCustomers(JSON.parse(e.newValue));
        if (e.key === 'ALZINO_ERP_REPAIR_JOBS') setRepairJobs(JSON.parse(e.newValue));
        if (e.key === 'ALZINO_ERP_USED_PURCHASES') setUsedPurchases(JSON.parse(e.newValue));
        if (e.key === 'ALZINO_ERP_SUPPLIERS') setSuppliers(JSON.parse(e.newValue));
        if (e.key === 'ALZINO_ERP_EXPENSES') setExpenses(JSON.parse(e.newValue));
        if (e.key === 'ALZINO_ERP_WARRANTY_CLAIMS') setWarrantyClaims(JSON.parse(e.newValue));
        if (e.key === 'ALZINO_ERP_SHOP_CONFIG') setShopConfig(normalizeShopConfig(JSON.parse(e.newValue)));
      } catch (err) {
        console.warn('Cross-tab sync error:', err);
      }
    };
    window.addEventListener('storage', handleStorageChange);
    return () => window.removeEventListener('storage', handleStorageChange);
  }, []);

  // Enforce Cashier Access Control: Cashier can access 'pos', 'repairs', 'inventory', 'barcodes'
  useEffect(() => {
    if (role === 'cashier' && !['pos', 'repairs', 'inventory', 'barcodes'].includes(activeTab)) {
      handleSelectTab('pos');
    }
  }, [role, activeTab]);

  // Role Switcher Actions
  const handleLockToCashier = () => {
    handleNavigatePortal('/cashier');
  };

  const handleOpenAdminAuth = () => {
    setIsAdminAuthModalOpen(true);
  };

  const handleAdminAuthSuccess = useCallback(() => {
    setCloudHydrated(false);
    setRole('admin');
    setPortal('admin');
    const targetTab = initialRoute.portal === 'admin' ? (initialRoute.tab || 'dashboard') : 'dashboard';
    setActiveTab(targetTab);
    window.history.pushState(null, '', targetTab === 'dashboard' ? '/admin' : `/admin/${targetTab}`);
    setIsAdminAuthModalOpen(false);
  }, [initialRoute.portal, initialRoute.tab]);

  const handleCashierAuthSuccess = useCallback(() => {
    setIsCashierAuthOpen(false);
    window.history.pushState(null, '', cashierTargetPath || '/cashier');
    const route = parseRoute();
    setPortal('cashier');
    setRole('cashier');
    setActiveTab(route.tab || 'pos');
    setCloudHydrated(false);
  }, [cashierTargetPath]);

  useEffect(() => {
    const handleExpiredSession = event => {
      const expiredPortal = event.detail?.portal || role;
      setCloudHydrated(false);
      if (expiredPortal === 'cashier') {
        setRole('cashier');
        setPortal('cashier');
        setIsCashierAuthOpen(true);
      } else {
        setRole('admin');
        setPortal('admin');
        setIsAdminAuthModalOpen(true);
      }
    };
    window.addEventListener('alzino-cloud-auth-expired', handleExpiredSession);
    return () => window.removeEventListener('alzino-cloud-auth-expired', handleExpiredSession);
  }, [role]);

  useEffect(() => {
    const handleSyncStatus = event => {
      const { key, status, message, at } = event.detail || {};
      if (!key) return;
      setCloudSyncStatus(current => {
        const next = { ...current };
        if (status === 'saved') delete next[key];
        else if (status === 'conflict') delete next[key];
        else if (['queued', 'error', 'paused'].includes(status)) next[key] = { status, message, at };
        return next;
      });
    };
    const retryWhenConnected = () => retryPendingCloudWrites();
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('alzino-cloud-sync-status', handleSyncStatus);
    window.addEventListener('online', retryWhenConnected);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('alzino-cloud-auth-ready', retryWhenConnected);
    return () => {
      window.removeEventListener('alzino-cloud-sync-status', handleSyncStatus);
      window.removeEventListener('online', retryWhenConnected);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('alzino-cloud-auth-ready', retryWhenConnected);
    };
  }, []);

  // Apply theme class to <body>
  useEffect(() => {
    document.body.className = theme === 'cream' ? 'theme-cream' : 'theme-dark';
  }, [theme]);

  // Global Keyboard Shortcuts
  useEffect(() => {
    const handleKeyDown = (e) => {
      // Cmd+K or Ctrl+K or F8 -> Open Universal Search
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setIsSearchOpen(prev => !prev);
      } else if (e.key === 'F8') {
        e.preventDefault();
        setIsSearchOpen(prev => !prev);
      } else if (e.key === 'F1') {
        if (role === 'admin') {
          e.preventDefault();
          handleSelectTab('dashboard');
        }
      } else if (e.key === 'F2') {
        e.preventDefault();
        handleSelectTab('pos');
      } else if (e.key === 'F3') {
        e.preventDefault();
        handleSelectTab('inventory');
      } else if (e.key === 'F4') {
        if (role === 'admin') {
          e.preventDefault();
          handleSelectTab('used-phones');
        }
      } else if (e.key === 'F5') {
        e.preventDefault();
        handleSelectTab('repairs');
      } else if (e.key === 'F12') {
        e.preventDefault();
        if (role === 'admin') {
          handleLockToCashier();
        } else {
          handleOpenAdminAuth();
        }
      } else if (e.key === 'Escape') {
        setIsSearchOpen(false);
        setIsPulloutOpen(false);
        setIsAdminAuthModalOpen(false);
        setPrintData(null);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [role, handleSelectTab]);

  // Theme Toggle
  const toggleTheme = () => {
    setTheme(prev => prev === 'cream' ? 'dark' : 'cream');
  };

  // Printing Handlers
  const handlePrintInvoice = (inv, mode = 'thermal') => {
    setPrintData(inv);
    setPrintMode(mode);
  };

  const handlePrintVoucher = (voucher) => {
    setPrintData(voucher);
    setPrintMode('voucher');
  };

  const handlePrintRepairSlip = (repair) => {
    setPrintData(repair);
    setPrintMode('repair');
  };

  const handlePrintBarcodeSheet = (sheetConfig) => {
    setPrintData(sheetConfig);
    setPrintMode('barcodes');
  };

  const handlePrintKhataStatement = (statementData) => {
    setPrintData(statementData);
    setPrintMode('khata-statement');
  };

  const handlePrintZReport = (zData) => {
    setPrintData(zData);
    setPrintMode('z-report');
  };

  // Barcode Jump helper from Inventory
  const handleSelectBarcodeFromInventory = (item) => {
    setSelectedItemForBarcode(item);
    handleSelectTab('barcodes');
  };

  // Search Jump Action
  const handleSearchAction = (targetTab, item) => {
    handleSelectTab(targetTab);
  };

  // Badge Counts
  const lowStockCount = inventory.filter(i => i.stock <= i.lowStockThreshold).length;
  const pendingRepairsCount = repairJobs.filter(j => j.status !== 'Delivered').length;

  // Keep the protected admin workspace out of the rendered tree until both
  // the invited account and its authenticator factor have been verified.
  if (portal === 'admin' && isAdminAuthModalOpen) {
    return <AdminAuthModal isOpen onSuccess={handleAdminAuthSuccess} />;
  }
  if (portal === 'cashier' && isCashierAuthOpen) {
    return <PinAccessModal isOpen role="cashier" onSuccess={handleCashierAuthSuccess} shopName={shopConfig.name || 'ALZINO'} />;
  }

  return (
    <Suspense fallback={<div role="status" style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', color: 'var(--text-secondary)' }}>Loading workspace…</div>}>
    <>
      {portal === 'customer' ? (
        <CustomerStorefront
          shopConfig={shopConfig}
          inventory={inventory}
          usedPurchases={usedPurchases}
          repairJobs={repairJobs}
          onNavigatePortal={handleNavigatePortal}
          theme={theme}
        />
      ) : (
        <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', width: '100%', maxWidth: '100%', overflowX: 'hidden' }}>
          
          {/* Header */}
          <Header
            activeTab={activeTab}
            setActiveTab={handleSelectTab}
            theme={theme}
            toggleTheme={toggleTheme}
            openSearch={() => setIsSearchOpen(true)}
            openPullout={() => setIsPulloutOpen(true)}
            lowStockCount={lowStockCount}
            pendingRepairsCount={pendingRepairsCount}
            invoicesCount={invoices.length}
            shopConfig={shopConfig}
            role={role}
            onLockToCashier={handleLockToCashier}
            onOpenAdminAuth={handleOpenAdminAuth}
            onNavigatePortal={handleNavigatePortal}
          />

          {(!isOnline || Object.values(cloudSyncStatus).some(sync => ['error', 'paused'].includes(sync.status))) && (
            <section
              role="status"
              aria-live="polite"
              style={{
                display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem',
                flexWrap: 'wrap', padding: '0.65rem 1rem', margin: '0.65rem 1.25rem 0',
                border: '1px solid var(--border-color)', borderRadius: 'var(--radius-md)',
                background: 'rgba(234, 179, 8, 0.12)',
                color: 'var(--text-primary)', fontSize: '0.9rem'
              }}
            >
              <span>
                <strong>{!isOnline ? 'Offline.' : 'Sync needs attention.'}</strong>{' '}
                {!isOnline
                  ? 'Changes will sync when the connection returns.'
                  : Object.values(cloudSyncStatus).find(sync => ['error', 'paused'].includes(sync.status))?.message || 'Cloud sync is temporarily unavailable.'}
              </span>
            </section>
          )}

          {!cloudHydrated && (cloudHydrationPending || cloudSyncStatus.CLOUD) && (portal === 'admin' || portal === 'cashier') && (
            <div role="alertdialog" aria-modal="true" aria-labelledby="cloud-hydration-title" className="modal-backdrop" style={{ position: 'fixed', inset: 0, zIndex: 1600, display: 'grid', placeItems: 'center', padding: '1rem', background: 'rgba(10, 24, 20, 0.78)' }}>
              <section className="illoca-card" style={{ width: 'min(100%, 520px)', padding: '1.25rem', background: 'var(--surface-primary)', color: 'var(--text-primary)' }}>
                <h2 id="cloud-hydration-title" style={{ margin: '0 0 0.5rem', fontSize: '1.15rem' }}>{cloudHydrationPending ? 'Loading store data' : 'Store data is not loaded'}</h2>
                <p style={{ margin: '0 0 1rem', color: 'var(--text-secondary)', lineHeight: 1.5 }}>{cloudHydrationPending ? 'Please wait while the latest inventory, invoices, supplier balances, and customer records load.' : cloudSyncStatus.CLOUD.message || 'Cloud data must load before store records can be safely edited.'}</p>
                {!cloudHydrationPending && <button type="button" className="btn-primary" onClick={() => window.dispatchEvent(new Event('alzino-cloud-hydration-retry'))}>Retry loading store data</button>}
              </section>
            </div>
          )}

          {/* Main Tab Content */}
          <main style={{ flex: 1, width: '100%', maxWidth: '100%', boxSizing: 'border-box' }}>
        {activeTab === 'dashboard' && role === 'admin' && (
          <ExecutiveDashboard
            invoices={invoices}
            inventory={inventory}
            suppliers={suppliers}
            setInventory={setInventory}
            customers={customers}
            usedPurchases={usedPurchases}
            repairJobs={repairJobs}
            expenses={expenses}
            warrantyClaims={warrantyClaims}
            setWarrantyClaims={setWarrantyClaims}
            shopConfig={shopConfig}
            setActiveTab={setActiveTab}
            onNavigateTab={handleSelectTab}
            onPrintInvoice={handlePrintInvoice}
            onOpenProductInventory={handleOpenProductInventory}
          />
        )}

        {activeTab === 'pos' && (
          <PosBilling
            inventory={inventory}
            setInventory={setInventory}
            customers={customers}
            setCustomers={setCustomers}
            invoices={invoices}
            setInvoices={setInvoices}
            warrantyClaims={warrantyClaims}
            setWarrantyClaims={setWarrantyClaims}
            shopConfig={shopConfig}
            role={role}
            onPrintInvoice={handlePrintInvoice}
            quickBillProduct={quickBillProduct}
            clearQuickBillProduct={() => setQuickBillProduct(null)}
          />
        )}

        {activeTab === 'used-phones' && role === 'admin' && (
          <UsedMobileModule
            usedPurchases={usedPurchases}
            setUsedPurchases={setUsedPurchases}
            inventory={inventory}
            setInventory={setInventory}
            invoices={invoices}
            setInvoices={setInvoices}
            customers={customers}
            setCustomers={setCustomers}
            onPrintVoucher={handlePrintVoucher}
            onPrintInvoice={handlePrintInvoice}
            shopConfig={shopConfig}
          />
        )}

        {activeTab === 'repairs' && (
          <RepairLab
            repairJobs={repairJobs}
            setRepairJobs={setRepairJobs}
            invoices={invoices}
            setInvoices={setInvoices}
            customers={customers}
            setCustomers={setCustomers}
            inventory={inventory}
            setInventory={setInventory}
            shopConfig={shopConfig}
            role={role}
            onPrintRepairSlip={handlePrintRepairSlip}
            onPrintInvoice={handlePrintInvoice}
          />
        )}

        {activeTab === 'inventory' && (
          <InventoryManager
            inventory={inventory}
            setInventory={setInventory}
            suppliers={suppliers}
            setSuppliers={setSuppliers}
            role={role}
            shopConfig={shopConfig}
            onSelectBarcode={handleSelectBarcodeFromInventory}
            onPrintBarcodeSheet={handlePrintBarcodeSheet}
            onQuickBill={handleQuickBill}
            initialSearchTerm={inventorySearchTerm}
            onClearInitialSearchTerm={() => setInventorySearchTerm('')}
            onOpenUsedMobileIntake={() => handleSelectTab('used-phones')}
          />
        )}

        {activeTab === 'invoices' && role === 'admin' && (
          <InvoicesHub
            invoices={invoices}
            setInvoices={setInvoices}
            customers={customers}
            setCustomers={setCustomers}
            repairJobs={repairJobs}
            setRepairJobs={setRepairJobs}
            shopConfig={shopConfig}
            role={role}
            onPrintInvoice={handlePrintInvoice}
            onNavigateTab={handleSelectTab}
          />
        )}

        {activeTab === 'returns' && role === 'admin' && (
          <ReturnsManager
            invoices={invoices}
            setInvoices={setInvoices}
            inventory={inventory}
            setInventory={setInventory}
            customers={customers}
            setCustomers={setCustomers}
            suppliers={suppliers}
            shopConfig={shopConfig}
          />
        )}

        {activeTab === 'barcodes' && (
          <BarcodeGenerator
            inventory={inventory}
            selectedItemForBarcode={selectedItemForBarcode}
            shopConfig={shopConfig}
            onPrintBarcodeSheet={handlePrintBarcodeSheet}
          />
        )}

        {(activeTab === 'khata' || activeTab === 'customers') && role === 'admin' && (
          <CustomerKhata
            key={activeTab}
            initialView={activeTab === 'khata' ? 'khata' : 'customers'}
            customers={customers}
            setCustomers={setCustomers}
            suppliers={suppliers}
            setSuppliers={setSuppliers}
            invoices={invoices}
            setInvoices={setInvoices}
            repairJobs={repairJobs}
            setRepairJobs={setRepairJobs}
            shopConfig={shopConfig}
            onPrintKhataStatement={handlePrintKhataStatement}
            onPrintInvoice={handlePrintInvoice}
            onPrintRepairSlip={handlePrintRepairSlip}
          />
        )}

        {(activeTab === 'expenses' || activeTab === 'suppliers') && role === 'admin' && (
          <ExpenseSupplier
            key={activeTab}
            initialSubTab={activeTab === 'suppliers' ? 'suppliers' : 'expenses'}
            expenses={expenses}
            setExpenses={setExpenses}
            suppliers={suppliers}
            setSuppliers={setSuppliers}
            inventory={inventory}
            setInventory={setInventory}
            invoices={invoices}
            setInvoices={setInvoices}
            role={role}
          />
        )}

        {activeTab === 'reports' && role === 'admin' && (
          <AnalyticsReports
            invoices={invoices}
            expenses={expenses}
            suppliers={suppliers}
            inventory={inventory}
            customers={customers}
            usedPurchases={usedPurchases}
            repairJobs={repairJobs}
            shopConfig={shopConfig}
            onPrintInvoice={handlePrintInvoice}
            onPrintZReport={handlePrintZReport}
            role={role}
          />
        )}

        {activeTab === 'settings' && role === 'admin' && (
          <SettingsBackup
            shopConfig={shopConfig}
            setShopConfig={setShopConfig}
            inventory={inventory}
            setInventory={setInventory}
            usedPurchases={usedPurchases}
            setUsedPurchases={setUsedPurchases}
            repairJobs={repairJobs}
            setRepairJobs={setRepairJobs}
            customers={customers}
            setCustomers={setCustomers}
            suppliers={suppliers}
            setSuppliers={setSuppliers}
            expenses={expenses}
            setExpenses={setExpenses}
            invoices={invoices}
            setInvoices={setInvoices}
            warrantyClaims={warrantyClaims}
            cloudRecoveryDrafts={cloudRecoveryDrafts}
            setWarrantyClaims={setWarrantyClaims}
            role={role}
            setRole={setRole}
            onPrintInvoice={handlePrintInvoice}
          />
        )}
      </main>

      {/* Minimal Footer */}
      <footer className="no-print" style={{
        padding: '0.65rem 1.25rem',
        borderTop: '1px solid var(--border-color)',
        fontSize: '0.75rem',
        color: 'var(--text-secondary)',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        background: 'var(--surface-primary)',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <span style={{ fontWeight: 700, fontFamily: 'var(--font-heading)' }}>{shopConfig.name} ERP</span>
          <span>• Old Bus Stand, Bodhan, Nizamabad, Telangana – 503185</span>
        </div>
        <div>
          <span>Keyboard: <kbd style={{ background: 'var(--border-color)', padding: '0.1rem 0.35rem', borderRadius: '3px' }}>F2: POS</kbd> <kbd style={{ background: 'var(--border-color)', padding: '0.1rem 0.35rem', borderRadius: '3px' }}>F3: Stock</kbd> <kbd style={{ background: 'var(--border-color)', padding: '0.1rem 0.35rem', borderRadius: '3px' }}>F4: Used Phone</kbd> <kbd style={{ background: 'var(--border-color)', padding: '0.1rem 0.35rem', borderRadius: '3px' }}>⌘K: Search</kbd></span>
        </div>
      </footer>

    </div>
    )}

      {/* Signature Illoca Feature Demo Pullout Drawer (Admin/Cashier only) */}
      {portal !== 'customer' && (
        <IllocaPulloutDrawer
          isOpen={isPulloutOpen}
          onClose={() => setIsPulloutOpen(false)}
          inventory={inventory}
          shopConfig={shopConfig}
          onSelectProduct={(p) => {
            setIsPulloutOpen(false);
            handleSelectTab('pos');
          }}
          onOpenProductInventory={handleOpenProductInventory}
        />
      )}

      {/* Universal Search Modal (Cmd+K / F8) */}
      <UniversalSearchModal
        isOpen={isSearchOpen}
        onClose={() => setIsSearchOpen(false)}
        inventory={inventory}
        repairJobs={repairJobs}
        usedPurchases={usedPurchases}
        customers={customers}
        invoices={invoices}
        onSelectAction={handleSearchAction}
      />

      {/* Print Document Modal */}
      {printData && (
        <PrintTemplates
          printData={printData}
          printMode={printMode}
          shopConfig={shopConfig}
          onClosePrint={() => setPrintData(null)}
        />
      )}

      {/* Admin authenticator gate */}
      <AdminAuthModal
        isOpen={isAdminAuthModalOpen}
        onClose={portal === 'admin' ? undefined : () => setIsAdminAuthModalOpen(false)}
        onSuccess={handleAdminAuthSuccess}
      />

      {/* Global Product QR Scan Specifications, Colours & Terms Modal */}
      {scannedProductModal && (
        <ProductScanDetailsModal
          product={scannedProductModal}
          inventory={inventory}
          isOpen={!!scannedProductModal}
          onClose={() => {
            setScannedProductModal(null);
            if (typeof window !== 'undefined' && window.location.search.includes('product=')) {
              window.history.replaceState(null, '', window.location.pathname);
            }
          }}
          onQuickBill={handleQuickBill}
          shopConfig={shopConfig}
          role={role}
        />
      )}

    </>
    </Suspense>
  );
}

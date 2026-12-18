import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Gift, RotateCw, X, Copy, Check } from 'lucide-react';
import { getProductSellingPrice, isProductEligibleForStorefront } from '../utils/storefrontProductRules';
import { normalizeProductCategory } from '../utils/customTaxonomy';
import { getSupabaseClient } from '../utils/supabaseClient';

const FLYER_SEEN_KEY = 'ALZINO_SPIN_FLYER_SEEN_AT';
const VOUCHER_KEY = 'ALZINO_SPIN_VOUCHER';
const RETRY_KEY = 'ALZINO_SPIN_RETRY_AVAILABLE';
const VOUCHER_VALID_MS = 7 * 24 * 60 * 60 * 1000;

export const readSavedSpinVoucher = () => {
  try {
    const value = JSON.parse(window.localStorage.getItem(VOUCHER_KEY) || 'null');
    return value && Number(value.expiresAt) > Date.now() ? value : null;
  } catch {
    return null;
  }
};

const getPrizeLabel = prize => prize.kind === 'retry' ? 'ONE MORE TRY' : prize.kind === 'percent'
  ? `${prize.value}% OFF`
  : `₹${prize.value} OFF`;

const getStockedProductGroups = products => {
  const groups = new Set();
  (products || []).forEach(product => {
    if (!isProductEligibleForStorefront(product) || Number(product.stock) <= 0 || getProductSellingPrice(product) <= 0) return;
    const category = normalizeProductCategory(product.category).toLowerCase();
    if (/accessor/.test(category)) groups.add('accessories');
    if (/appliance/.test(category)) groups.add('appliances');
    if (/mobile|phone|tablet/.test(category)) groups.add('mobiles');
  });
  return groups;
};

export const getSpinVoucherDiscount = (voucher, cartItems = []) => {
  if (!voucher || Number(voucher.expiresAt) <= Date.now()) return 0;
  const eligibleItems = cartItems.filter(item => {
    if (voucher.scope === 'all') return true;
    const category = normalizeProductCategory(item.category).toLowerCase();
    if (voucher.scope === 'accessories') return /accessor/.test(category);
    if (voucher.scope === 'appliances') return /appliance/.test(category);
    if (voucher.scope === 'mobiles') return /mobile|phone|tablet/.test(category);
    return false;
  });
  const eligibleSubtotal = eligibleItems.reduce((total, item) => total + Number(item.price || 0) * Number(item.qty || 0), 0);
  if (eligibleSubtotal < Number(voucher.minSpend || 0)) return 0;
  const discount = voucher.kind === 'percent'
    ? Math.round(eligibleSubtotal * Number(voucher.value || 0) / 100)
    : Number(voucher.value || 0);
  return Math.min(eligibleSubtotal, Number(voucher.maxDiscount || discount), discount);
};

export default function StorefrontSpinWheel({ products = [], voucher, onVoucherChange = () => {} }) {
  const [open, setOpen] = useState(false);
  const [rotation, setRotation] = useState(0);
  const [spinning, setSpinning] = useState(false);
  const [wonVoucher, setWonVoucher] = useState(voucher || readSavedSpinVoucher);
  const [copied, setCopied] = useState(false);
  const [retryAvailable, setRetryAvailable] = useState(() => { try { return window.localStorage.getItem(RETRY_KEY) === 'true'; } catch { return false; } });
  const [retrySpent, setRetrySpent] = useState(() => { try { return window.localStorage.getItem(`${RETRY_KEY}_SPENT`) === 'true'; } catch { return false; } });
  const [tryAgainMessage, setTryAgainMessage] = useState(false);
  const spinTimer = useRef(null);
  const stockedGroups = useMemo(() => getStockedProductGroups(products), [products]);
  const prizes = useMemo(() => {
    const available = [
      { id: 'bill-50', kind: 'flat', value: 50, minSpend: 999, scope: 'all', maxDiscount: 50, weight: 28, title: '₹50 off', detail: 'on bills above ₹999' },
      { id: 'bill-100', kind: 'flat', value: 100, minSpend: 2499, scope: 'all', maxDiscount: 100, weight: 20, title: '₹100 off', detail: 'on bills above ₹2,499' },
      { id: 'bill-150', kind: 'flat', value: 150, minSpend: 3999, scope: 'all', maxDiscount: 150, weight: 12, title: '₹150 off', detail: 'on bills above ₹3,999' },
      { id: 'bill-500', kind: 'flat', value: 500, minSpend: 9999, scope: 'all', maxDiscount: 500, weight: 3, title: '₹500 off', detail: 'on bills above ₹9,999' },
      ...(!retrySpent ? [{ id: 'one-more-try', kind: 'retry', value: 0, minSpend: 0, scope: 'all', maxDiscount: 0, weight: 10, title: 'One more try', detail: 'Spin once more for another reward' }] : []),
    ];
    if (stockedGroups.has('accessories')) available.push({ id: 'accessories-5', kind: 'percent', value: 5, minSpend: 499, scope: 'accessories', maxDiscount: 250, weight: 20, title: '5% off', detail: 'in stock accessories, up to ₹250' });
    if (stockedGroups.has('appliances')) available.push({ id: 'appliances-3', kind: 'percent', value: 3, minSpend: 2999, scope: 'appliances', maxDiscount: 500, weight: 12, title: '3% off', detail: 'in stock appliances, up to ₹500' });
    if (stockedGroups.has('mobiles')) available.push({ id: 'mobiles-3', kind: 'percent', value: 3, minSpend: 4999, scope: 'mobiles', maxDiscount: 500, weight: 8, title: '3% off', detail: 'in stock phones and tablets, up to ₹500' });
    return available;
  }, [stockedGroups, retrySpent]);
  const activeVoucher = voucher || wonVoucher;
  const voucherExpired = activeVoucher && Number(activeVoucher.expiresAt) <= Date.now();

  useEffect(() => {
    if (voucher) setWonVoucher(voucher);
  }, [voucher]);

  useEffect(() => {
    if (activeVoucher && !voucherExpired) return undefined;
    let seenAt = 0;
    try { seenAt = Number(window.localStorage.getItem(FLYER_SEEN_KEY)) || 0; } catch {}
    if (Date.now() - seenAt < VOUCHER_VALID_MS) return undefined;
    const timer = window.setTimeout(() => {
      setOpen(true);
      try { window.localStorage.setItem(FLYER_SEEN_KEY, String(Date.now())); } catch {}
    }, 1800);
    return () => window.clearTimeout(timer);
  }, [activeVoucher, voucherExpired]);

  useEffect(() => () => window.clearTimeout(spinTimer.current), []);

  useEffect(() => {
    if (!activeVoucher) return undefined;
    const remaining = Number(activeVoucher.expiresAt) - Date.now();
    if (remaining <= 0) {
      setWonVoucher(null);
      onVoucherChange(null);
      try { window.localStorage.removeItem(VOUCHER_KEY); } catch {}
      return undefined;
    }
    const expiryTimer = window.setTimeout(() => {
      setWonVoucher(null);
      onVoucherChange(null);
      try { window.localStorage.removeItem(VOUCHER_KEY); } catch {}
    }, remaining + 100);
    return () => window.clearTimeout(expiryTimer);
  }, [activeVoucher, onVoucherChange]);

  useEffect(() => {
    if (!open) return undefined;
    const handleEscape = event => {
      if (event.key === 'Escape' && !spinning) setOpen(false);
    };
    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [open, spinning]);

  const spin = () => {
    if (spinning || (activeVoucher && !voucherExpired)) return;
    if (retryAvailable) {
      setRetryAvailable(false);
      setRetrySpent(true);
      try { window.localStorage.removeItem(RETRY_KEY); window.localStorage.setItem(`${RETRY_KEY}_SPENT`, 'true'); } catch {}
    }
    const poolSize = prizes.reduce((sum, prize) => sum + prize.weight, 0);
    let pick = Math.random() * poolSize;
    const prizeIndex = prizes.findIndex(prize => (pick -= prize.weight) < 0);
    const winner = prizes[Math.max(0, prizeIndex)];
    const segment = 360 / prizes.length;
    const currentAngle = ((rotation % 360) + 360) % 360;
    const targetAngle = (360 - ((Math.max(0, prizeIndex) + 0.5) * segment)) % 360;
    const change = (targetAngle - currentAngle + 360) % 360;
    const nextRotation = rotation + 6 * 360 + change;
    const supabase = winner.kind === 'retry' ? null : getSupabaseClient();
    let voucherRequest = Promise.resolve({ error: new Error('Voucher service is unavailable.'), data: null });
    if (supabase) {
      let deviceId = '';
      try {
        deviceId = window.localStorage.getItem('ALZINO_SPIN_DEVICE_ID') || '';
        if (!deviceId) {
          deviceId = window.crypto?.randomUUID?.() || 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, char => {
            const value = Math.floor(Math.random() * 16);
            return (char === 'x' ? value : (value & 3) | 8).toString(16);
          });
          window.localStorage.setItem('ALZINO_SPIN_DEVICE_ID', deviceId);
        }
      } catch {}
      voucherRequest = supabase.functions.invoke('issue-spin-voucher', { body: { deviceId, prizeId: winner.id } });
    }
    setSpinning(true);
    setRotation(nextRotation);
    spinTimer.current = window.setTimeout(async () => {
      if (winner.kind === 'retry') {
        setTryAgainMessage(true);
        setRetryAvailable(true);
        try { window.localStorage.setItem(RETRY_KEY, 'true'); } catch {}
        setSpinning(false);
        return;
      }
      setTryAgainMessage(false);
      const { data: issued, error: issueError } = await voucherRequest;
      if (issueError || !issued?.voucher) {
        setTryAgainMessage(true);
        setRetryAvailable(true);
        try { window.localStorage.setItem(RETRY_KEY, 'true'); } catch {}
        setSpinning(false);
        return;
      }
      const nextVoucher = issued.voucher;
      const issuedAt = Number(nextVoucher.issuedAt) || Date.now();
      setWonVoucher(nextVoucher);
      onVoucherChange(nextVoucher);
      try {
        window.localStorage.setItem(VOUCHER_KEY, JSON.stringify(nextVoucher));
        window.localStorage.setItem(FLYER_SEEN_KEY, String(issuedAt));
      } catch {}
      const supabase = getSupabaseClient();
      if (supabase) supabase.from('spin_vouchers').insert({
        code: nextVoucher.code, prize_id: nextVoucher.prizeId, label: nextVoucher.label,
        detail: nextVoucher.detail, kind: nextVoucher.kind, value: nextVoucher.value,
        min_spend: nextVoucher.minSpend, scope: nextVoucher.scope,
        max_discount: nextVoucher.maxDiscount, issued_at: new Date(issuedAt).toISOString(),
        expires_at: new Date(nextVoucher.expiresAt).toISOString()
      }).then(({ error }) => {
        if (error) console.warn('Spin voucher could not be saved for counter redemption.', error.message);
      });
      setSpinning(false);
    }, 5200);
  };

  const copyCode = async () => {
    if (!activeVoucher?.code) return;
    try {
      await navigator.clipboard.writeText(activeVoucher.code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {}
  };

  const colors = ['#0C5B43', '#EAB308', '#2563EB', '#DB2777', '#7C3AED', '#EA580C'];
  const gradient = `conic-gradient(${prizes.map((prize, index) => `${colors[index % colors.length]} ${index * 100 / prizes.length}% ${(index + 1) * 100 / prizes.length}%`).join(', ')})`;

  return (
    <>
      <style>{`
        @keyframes alzino-wheel-pulse { 0%,100% { box-shadow: 0 8px 24px rgba(12,91,67,.26); } 50% { box-shadow: 0 10px 32px rgba(234,179,8,.55); } }
        @keyframes alzino-wheel-spin-icon { to { transform: rotate(360deg); } }
        @media (max-width: 768px) { .alzino-spin-float { bottom: 156px !important; right: 14px !important; } .alzino-spin-dialog { width: calc(100vw - 28px) !important; max-height: calc(100dvh - 38px) !important; overflow-y: auto !important; } }
      `}</style>
      {!open && (
        <button className="alzino-spin-float" type="button" onClick={() => setOpen(true)} aria-label="Open ALZINO Spin and Win" title="Spin & Win" style={{ position: 'fixed', zIndex: 998, right: 24, bottom: 26, display: 'flex', alignItems: 'center', gap: 8, border: '2px solid #fff', borderRadius: 999, padding: '11px 16px', background: 'linear-gradient(135deg,#0C5B43,#13815f)', color: '#fff', fontWeight: 900, cursor: 'pointer', animation: 'alzino-wheel-pulse 2.4s ease-in-out infinite' }}>
          <Gift size={20} /> <span>SPIN & WIN</span>
        </button>
      )}
      {open && (
        <div role="presentation" onMouseDown={event => { if (event.target === event.currentTarget && !spinning) setOpen(false); }} style={{ position: 'fixed', inset: 0, zIndex: 10050, display: 'grid', placeItems: 'center', padding: 14, background: 'rgba(13,28,23,.66)', backdropFilter: 'blur(5px)' }}>
          <section className="alzino-spin-dialog" role="dialog" aria-modal="true" aria-labelledby="alzino-spin-title" style={{ position: 'relative', width: 'min(460px, calc(100vw - 28px))', maxHeight: 'calc(100dvh - 34px)', overflowY: 'auto', borderRadius: 24, padding: '24px 22px 22px', background: 'linear-gradient(160deg,#fffdf4,#f6f2e5)', color: '#18352c', boxShadow: '0 24px 80px rgba(0,0,0,.34)', textAlign: 'center' }}>
            <button type="button" onClick={() => !spinning && setOpen(false)} aria-label="Close Spin and Win" style={{ position: 'absolute', top: 13, right: 13, width: 36, height: 36, display: 'grid', placeItems: 'center', background: '#fff', border: '1px solid #ded8c8', borderRadius: 11, cursor: spinning ? 'not-allowed' : 'pointer' }}><X size={19} /></button>
            <div style={{ display: 'inline-flex', alignItems: 'center', borderRadius: 999, background: '#e2f3ea', color: '#0c5b43', padding: '6px 11px', fontSize: 12, fontWeight: 900, letterSpacing: '.04em' }}>ALZINO CUSTOMER REWARDS</div>
            <h2 id="alzino-spin-title" style={{ margin: '13px 38px 5px', fontSize: 27, lineHeight: 1.1, fontWeight: 950 }}>Spin & Win</h2>
            <p style={{ margin: '0 0 17px', color: '#66736c', fontSize: 14 }}>Win a voucher for products currently in stock.</p>
            <div style={{ position: 'relative', width: 284, height: 284, maxWidth: '80vw', maxHeight: '80vw', margin: '0 auto 18px' }}>
              <div style={{ position: 'absolute', zIndex: 2, top: -7, left: '50%', transform: 'translateX(-50%)', width: 0, height: 0, borderLeft: '16px solid transparent', borderRight: '16px solid transparent', borderTop: '30px solid #eab308', filter: 'drop-shadow(0 2px 2px rgba(0,0,0,.2))' }} />
              <div style={{ position: 'absolute', inset: 0, borderRadius: '50%', border: '7px solid #fff', boxShadow: '0 8px 25px rgba(25,54,44,.2)', overflow: 'hidden', background: gradient, transform: `rotate(${rotation}deg)`, transition: spinning ? 'transform 5.1s cubic-bezier(.12,.72,.08,1)' : 'transform .3s ease' }}>
                {prizes.map((prize, index) => <span key={prize.id} style={{ position: 'absolute', left: '50%', top: '50%', width: 78, marginLeft: -39, marginTop: -9, color: '#fff', fontSize: 11, lineHeight: 1.05, fontWeight: 950, textShadow: '0 1px 3px rgba(0,0,0,.55)', transform: `rotate(${(index + .5) * 360 / prizes.length}deg) translateY(-91px) rotate(90deg)` }}>{getPrizeLabel(prize)}</span>)}
              </div>
              <div style={{ position: 'absolute', inset: 'calc(50% - 31px)', zIndex: 1, border: '5px solid #fff', borderRadius: '50%', display: 'grid', placeItems: 'center', background: '#f6c744', color: '#143c30', fontWeight: 1000, fontSize: 11, boxShadow: '0 2px 10px rgba(0,0,0,.2)' }}>ALZINO</div>
            </div>
            {activeVoucher && !voucherExpired ? (
              <div style={{ padding: 15, borderRadius: 16, border: '1px solid #b8ddc8', background: '#effaf3', textAlign: 'left' }}>
                <div style={{ fontWeight: 900, fontSize: 18, color: '#0c5b43' }}>You won {activeVoucher.label}</div>
                <div style={{ marginTop: 4, color: '#4f635a', fontSize: 13 }}>{activeVoucher.detail}</div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginTop: 12 }}>
                  <code style={{ fontSize: 18, fontWeight: 950, letterSpacing: '.08em', color: '#173d31' }}>{activeVoucher.code}</code>
                  <button type="button" onClick={copyCode} style={{ display: 'flex', alignItems: 'center', gap: 6, border: 0, borderRadius: 10, padding: '9px 12px', background: '#0c5b43', color: '#fff', fontWeight: 800, cursor: 'pointer' }}>{copied ? <Check size={15} /> : <Copy size={15} />}{copied ? 'Copied' : 'Copy'}</button>
                </div>
                <div style={{ marginTop: 9, fontSize: 12, color: '#63746c' }}>Show this code at the Bodhan counter by {new Date(activeVoucher.expiresAt).toLocaleDateString('en-IN')}.</div>
              </div>
            ) : (
              <>
              {tryAgainMessage && <div role="status" style={{ marginBottom: 10, padding: 10, borderRadius: 12, background: '#fff6d8', color: '#73520a', fontWeight: 800 }}>One more try is yours. Spin again!</div>}
              <button type="button" onClick={spin} disabled={spinning} style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 9, width: '100%', minHeight: 50, border: 0, borderRadius: 14, background: spinning ? '#92aa9f' : '#0c5b43', color: '#fff', fontSize: 16, fontWeight: 950, cursor: spinning ? 'wait' : 'pointer', boxShadow: '0 6px 16px rgba(12,91,67,.22)' }}>
                <RotateCw size={19} style={{ animation: spinning ? 'alzino-wheel-spin-icon 1s linear infinite' : 'none' }} /> {spinning ? 'Spinning…' : retryAvailable ? 'SPIN AGAIN' : 'SPIN NOW'}
              </button>
              </>
            )}
            <p style={{ margin: '11px 5px 0', color: '#7b827d', fontSize: 11, lineHeight: 1.45 }}>Voucher valid for 7 days. Enter the code at the Bodhan counter when billing.</p>
          </section>
        </div>
      )}
    </>
  );
}

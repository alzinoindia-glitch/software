import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.117.3';

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  { auth: { persistSession: false, autoRefreshToken: false } }
);

const corsHeaders = {
  'Access-Control-Allow-Origin': 'https://alzino.shop',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store, max-age=0'
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' }
});
const encoder = new TextEncoder();
const hex = (bytes: Uint8Array) => Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
const digest = async (value: string) => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))));
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const newVoucherCode = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return `ALZ-${Array.from(bytes, value => alphabet[value % alphabet.length]).join('')}`;
};

async function issueVoucher(request: Request, body: Record<string, unknown>) {
  if (body.action === 'claim') {
    const deviceId = typeof body.deviceId === 'string' ? body.deviceId : '';
    const code = typeof body.code === 'string' ? body.code.trim().toUpperCase() : '';
    const name = typeof body.name === 'string' ? body.name.trim().replace(/\s+/g, ' ') : '';
    const phone = typeof body.phone === 'string' ? body.phone.replace(/\D/g, '').slice(-10) : '';
    if (!/^[0-9a-f-]{36}$/i.test(deviceId) || !/^ALZ-[A-Z0-9]{8}$/.test(code)) return json({ error: 'Invalid reward claim.' }, 400);
    if (name.length < 2 || name.length > 80 || !/^\d{10}$/.test(phone)) return json({ error: 'Enter a name and valid 10-digit mobile number.' }, 400);
    const deviceHash = await digest(`alzino-spin:${deviceId}`);
    const { data, error } = await supabase.rpc('claim_spin_voucher', {
      p_code: code, p_device_hash: deviceHash, p_customer_name: name, p_customer_phone: phone
    });
    if (error) {
      if (error.code === '23505') return json({ error: 'This mobile number has already claimed a reward.' }, 409);
      throw error;
    }
    return data?.claimed ? json({ claimed: true }) : json({ error: data?.reason || 'The reward could not be claimed.' }, 409);
  }

  const deviceId = typeof body.deviceId === 'string' ? body.deviceId : '';
  if (!/^[0-9a-f-]{36}$/i.test(deviceId)) return json({ error: 'A valid device token is required.' }, 400);
  const optionalPrizeIds = Array.isArray(body.availablePrizeIds) ? body.availablePrizeIds : [];

  const ip = request.headers.get('cf-connecting-ip') || request.headers.get('x-real-ip') || request.headers.get('x-forwarded-for')?.split(',')[0].trim() || 'unknown';
  const ipBucket = await digest(`spin-voucher:${ip}`);
  const { data: allowed, error: limitError } = await supabase.rpc('take_authenticator_login_attempt', { p_bucket_hash: ipBucket });
  if (limitError) throw limitError;
  if (allowed !== true) return json({ error: 'Too many voucher attempts from this connection. Please try again later.' }, 429);

  // The browser can request available product groups, but the fixed-value
  // prizes and their odds are always server controlled.
  const prizePool = [
    { id: 'bill-50', weight: 28 },
    { id: 'bill-100', weight: 20 },
    { id: 'bill-150', weight: 12 },
    { id: 'bill-500', weight: 3 },
    ...(optionalPrizeIds.includes('accessories-5') ? [{ id: 'accessories-5', weight: 20 }] : []),
    ...(optionalPrizeIds.includes('appliances-3') ? [{ id: 'appliances-3', weight: 12 }] : []),
    ...(optionalPrizeIds.includes('mobiles-3') ? [{ id: 'mobiles-3', weight: 8 }] : [])
  ];
  const totalWeight = prizePool.reduce((sum, prize) => sum + prize.weight, 0);
  const random = crypto.getRandomValues(new Uint32Array(1))[0] / 0x1_0000_0000;
  let draw = random * totalWeight;
  const prizeId = prizePool.find(prize => (draw -= prize.weight) < 0)?.id || 'bill-50';
  const deviceHash = await digest(`alzino-spin:${deviceId}`);
  const { data, error } = await supabase.rpc('issue_spin_voucher', {
    p_code: newVoucherCode(), p_device_hash: deviceHash, p_prize_id: prizeId
  });
  if (error) throw error;
  if (!data?.voucher) throw new Error('Voucher service did not return an issued code.');
  return json(data);
}

Deno.serve(async request => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);
  const origin = request.headers.get('origin');
  if (origin !== 'https://alzino.shop' && origin !== 'https://www.alzino.shop' && origin !== 'http://localhost:5173') {
    return json({ error: 'Origin not allowed.' }, 403);
  }
  try {
    return await issueVoucher(request, await request.json());
  } catch (error) {
    console.error('[issue-spin-voucher]', error instanceof Error ? error.message : 'Unknown failure');
    return json({ error: 'Voucher service is temporarily unavailable.' }, 500);
  }
});

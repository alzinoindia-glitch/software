-- Public customers may issue only one of the fixed, bounded promotions.
-- Staff can read vouchers for their shop and redeem them once at billing.
create table if not exists public.spin_vouchers (
  code text primary key,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  device_hash text not null check (device_hash ~ '^[0-9a-f]{64}$'),
  prize_id text not null,
  label text not null,
  detail text not null,
  kind text not null check (kind in ('flat', 'percent')),
  value integer not null check (value > 0),
  min_spend integer not null check (min_spend >= 0),
  scope text not null check (scope in ('all', 'accessories', 'appliances', 'mobiles')),
  max_discount integer not null check (max_discount > 0),
  issued_at timestamptz not null,
  expires_at timestamptz not null,
  redeemed_at timestamptz,
  invoice_no text,
  created_at timestamptz not null default now(),
  constraint spin_vouchers_expiry_window check (expires_at > issued_at and expires_at <= issued_at + interval '7 days 5 minutes'),
  constraint spin_vouchers_promo_shape check (
    (prize_id = 'bill-50' and kind = 'flat' and value = 50 and min_spend = 999 and scope = 'all' and max_discount = 50) or
    (prize_id = 'bill-100' and kind = 'flat' and value = 100 and min_spend = 2499 and scope = 'all' and max_discount = 100) or
    (prize_id = 'bill-150' and kind = 'flat' and value = 150 and min_spend = 3999 and scope = 'all' and max_discount = 150) or
    (prize_id = 'bill-500' and kind = 'flat' and value = 500 and min_spend = 9999 and scope = 'all' and max_discount = 500) or
    (prize_id = 'accessories-5' and kind = 'percent' and value = 5 and min_spend = 499 and scope = 'accessories' and max_discount = 250) or
    (prize_id = 'appliances-3' and kind = 'percent' and value = 3 and min_spend = 2999 and scope = 'appliances' and max_discount = 500) or
    (prize_id = 'mobiles-3' and kind = 'percent' and value = 3 and min_spend = 4999 and scope = 'mobiles' and max_discount = 500)
  )
);
create index if not exists spin_vouchers_device_expiry_idx
  on public.spin_vouchers (organization_id, device_hash, expires_at desc);
alter table public.spin_vouchers
  add constraint spin_vouchers_code_format check (code ~ '^ALZ-[A-Z0-9]{8}$');

create or replace function private.set_spin_voucher_organization()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  select o.id into new.organization_id
  from public.organizations o
  where o.slug = 'alzino'
  order by o.created_at
  limit 1;
  if new.organization_id is null then
    raise exception 'ALZINO shop is not initialized.' using errcode = '23503';
  end if;
  return new;
end;
$function$;
revoke all on function private.set_spin_voucher_organization() from public, anon, authenticated;

drop trigger if exists spin_vouchers_set_organization on public.spin_vouchers;
create trigger spin_vouchers_set_organization
before insert on public.spin_vouchers
for each row execute function private.set_spin_voucher_organization();

alter table public.spin_vouchers enable row level security;
revoke all on public.spin_vouchers from public, anon, authenticated;
grant select on public.spin_vouchers to authenticated;
grant all on public.spin_vouchers to service_role;

create or replace function public.issue_spin_voucher(p_code text, p_device_hash text, p_prize_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_org_id uuid;
  v_existing public.spin_vouchers%rowtype;
  v_prize record;
  v_issued_at timestamptz := now();
  v_created public.spin_vouchers%rowtype;
begin
  if p_device_hash !~ '^[0-9a-f]{64}$' or p_code !~ '^ALZ-[A-Z0-9]{8}$' then
    raise exception 'Invalid voucher request.' using errcode = '22023';
  end if;
  select o.id into v_org_id from public.organizations o where o.slug = 'alzino' order by o.created_at limit 1;
  if v_org_id is null then raise exception 'ALZINO shop is not initialized.' using errcode = '23503'; end if;

  perform pg_advisory_xact_lock(hashtextextended(p_device_hash, 0));
  select * into v_existing from public.spin_vouchers v
  where v.organization_id = v_org_id and v.device_hash = p_device_hash
    and v.redeemed_at is null and v.expires_at > v_issued_at
  order by v.issued_at desc limit 1;
  if found then
    return jsonb_build_object('voucher', jsonb_build_object(
      'code', v_existing.code, 'prizeId', v_existing.prize_id, 'label', v_existing.label,
      'detail', v_existing.detail, 'kind', v_existing.kind, 'value', v_existing.value,
      'minSpend', v_existing.min_spend, 'scope', v_existing.scope,
      'maxDiscount', v_existing.max_discount, 'issuedAt', extract(epoch from v_existing.issued_at) * 1000,
      'expiresAt', extract(epoch from v_existing.expires_at) * 1000
    ), 'existing', true);
  end if;

  select * into v_prize from (values
    ('bill-50', '₹50 off', 'on bills above ₹999', 'flat', 50, 999, 'all', 50),
    ('bill-100', '₹100 off', 'on bills above ₹2,499', 'flat', 100, 2499, 'all', 100),
    ('bill-150', '₹150 off', 'on bills above ₹3,999', 'flat', 150, 3999, 'all', 150),
    ('bill-500', '₹500 off', 'on bills above ₹9,999', 'flat', 500, 9999, 'all', 500),
    ('accessories-5', '5% off', 'in stock accessories, up to ₹250', 'percent', 5, 499, 'accessories', 250),
    ('appliances-3', '3% off', 'in stock appliances, up to ₹500', 'percent', 3, 2999, 'appliances', 500),
    ('mobiles-3', '3% off', 'in stock phones and tablets, up to ₹500', 'percent', 3, 4999, 'mobiles', 500)
  ) as p(prize_id, label, detail, kind, value, min_spend, scope, max_discount)
  where p.prize_id = p_prize_id;
  if not found then raise exception 'This prize is not eligible for a voucher.' using errcode = '22023'; end if;

  insert into public.spin_vouchers (
    code, organization_id, device_hash, prize_id, label, detail, kind, value,
    min_spend, scope, max_discount, issued_at, expires_at
  ) values (
    upper(p_code), v_org_id, p_device_hash, v_prize.prize_id, v_prize.label, v_prize.detail,
    v_prize.kind, v_prize.value, v_prize.min_spend, v_prize.scope, v_prize.max_discount,
    v_issued_at, v_issued_at + interval '7 days'
  ) returning * into v_created;

  return jsonb_build_object('voucher', jsonb_build_object(
    'code', v_created.code, 'prizeId', v_created.prize_id, 'label', v_created.label,
    'detail', v_created.detail, 'kind', v_created.kind, 'value', v_created.value,
    'minSpend', v_created.min_spend, 'scope', v_created.scope,
    'maxDiscount', v_created.max_discount, 'issuedAt', extract(epoch from v_created.issued_at) * 1000,
    'expiresAt', extract(epoch from v_created.expires_at) * 1000
  ), 'existing', false);
end;
$function$;
revoke all on function public.issue_spin_voucher(text, text, text) from public, anon, authenticated;
grant execute on function public.issue_spin_voucher(text, text, text) to service_role;

drop policy if exists "staff read shop spin vouchers" on public.spin_vouchers;
create policy "staff read shop spin vouchers"
on public.spin_vouchers for select to authenticated
using (
  organization_id = (select private.current_organization_id())
  and (select private.current_staff_role()) in ('admin', 'cashier')
);

create or replace function public.redeem_spin_voucher(p_code text, p_invoice_no text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_voucher public.spin_vouchers%rowtype;
begin
  if auth.uid() is null or (select auth.jwt() ->> 'aal') <> 'aal2' then
    raise exception 'A verified staff session is required.' using errcode = '42501';
  end if;
  if (select private.current_staff_role()) not in ('admin', 'cashier') then
    raise exception 'This staff account cannot redeem vouchers.' using errcode = '42501';
  end if;

  update public.spin_vouchers v
  set redeemed_at = now(), invoice_no = nullif(btrim(p_invoice_no), '')
  where v.code = upper(btrim(p_code))
    and v.organization_id = (select private.current_organization_id())
    and v.redeemed_at is null and v.expires_at > now()
  returning v.* into v_voucher;

  if not found then
    return jsonb_build_object('valid', false, 'reason', 'Voucher is invalid, expired, or already used.');
  end if;
  return jsonb_build_object('valid', true, 'code', v_voucher.code, 'discount', v_voucher.value, 'label', v_voucher.label, 'invoiceNo', v_voucher.invoice_no);
end;
$function$;
revoke all on function public.redeem_spin_voucher(text, text) from public, anon;
grant execute on function public.redeem_spin_voucher(text, text) to authenticated;

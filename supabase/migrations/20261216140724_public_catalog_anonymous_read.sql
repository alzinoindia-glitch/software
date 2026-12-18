-- The public storefront reads the published catalog without a staff session.
-- Let anonymous visitors see only products that are explicitly published and
-- currently available. Keep staff access scoped to their own organization.
alter table public.catalog_products enable row level security;

revoke all privileges on table public.catalog_products from public, anon;
grant select on table public.catalog_products to anon;

grant select, insert, update, delete on table public.catalog_products to authenticated;
grant all privileges on table public.catalog_products to service_role;

drop policy if exists "public storefront reads available catalog" on public.catalog_products;
create policy "public storefront reads available catalog"
on public.catalog_products
for select
to anon
using (
  is_published is true
  and stock_status = 'Available in store'
);

-- Restrictive policies also constrain any older permissive policy that may
-- target PUBLIC, so anonymous access stays limited to storefront rows.
drop policy if exists "anonymous catalog access is storefront only" on public.catalog_products;
create policy "anonymous catalog access is storefront only"
on public.catalog_products
as restrictive
for select
to anon
using (
  is_published is true
  and stock_status = 'Available in store'
);

drop policy if exists "staff read organization catalog products" on public.catalog_products;
create policy "staff read organization catalog products"
on public.catalog_products
for select
to authenticated
using (
  organization_id = (select private.current_organization_id())
);

drop policy if exists "staff catalog access stays in organization" on public.catalog_products;
create policy "staff catalog access stays in organization"
on public.catalog_products
as restrictive
for select
to authenticated
using (
  organization_id = (select private.current_organization_id())
);

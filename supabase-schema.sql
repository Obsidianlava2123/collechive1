create table public.profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  username text constraint profiles_username_format_check
    check (username is null or username ~ '^[a-z0-9_]{3,24}$'),
  display_name text not null default 'My collector profile'
    check (char_length(display_name) <= 40),
  currency text not null default 'USD'
    check (currency in ('USD', 'PHP', 'EUR', 'GBP', 'JPY')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.profiles add column if not exists username text;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'profiles_username_format_check'
      and conrelid = 'public.profiles'::regclass
  ) then
    alter table public.profiles
      add constraint profiles_username_format_check
      check (username is null or username ~ '^[a-z0-9_]{3,24}$');
  end if;
end;
$$;

create unique index if not exists profiles_username_ci_unique
  on public.profiles (lower(username))
  where username is not null;

create or replace function public.username_is_available(p_username text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select lower(trim(coalesce(p_username, ''))) ~ '^[a-z0-9_]{3,24}$'
    and not exists (
      select 1
      from public.profiles
      where lower(username) = lower(trim(coalesce(p_username, '')))
    );
$$;

revoke all on function public.username_is_available(text) from public, anon, authenticated;
grant execute on function public.username_is_available(text) to anon, authenticated;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (user_id, username, display_name)
  values (
    new.id,
    nullif(lower(trim(new.raw_user_meta_data ->> 'username')), ''),
    left(
      coalesce(
        nullif(trim(new.raw_user_meta_data ->> 'display_name'), ''),
        new.email,
        'My collector profile'
      ),
      40
    )
  )
  on conflict (user_id) do nothing;
  return new;
end;
$$;

revoke all on function public.handle_new_user() from public, anon, authenticated;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create table public.collections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 40),
  description text not null default '' check (char_length(description) <= 140),
  cover_data text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id)
);

create unique index collections_user_name_ci
  on public.collections (user_id, lower(name));

create table public.collection_items (
  id uuid primary key default gen_random_uuid(),
  collection_id uuid not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  category text not null
    check (category in ('pokemon', 'yugioh', 'riftbound', 'hotwheels', 'matchbox', 'tomica')),
  item_condition text not null
    check (item_condition in ('Mint', 'Near mint', 'Excellent', 'Good', 'Played', 'Damaged')),
  quantity integer not null default 1 check (quantity between 1 and 9999),
  paid_each numeric(12, 2) not null default 0 check (paid_each >= 0),
  worth_each numeric(12, 2) not null default 0 check (worth_each >= 0),
  notes text not null default '' check (char_length(notes) <= 200),
  added_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (collection_id, user_id)
    references public.collections (id, user_id) on delete cascade
);

create table public.worth_history (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  recorded_at timestamptz not null default now(),
  total_worth numeric(14, 2) not null check (total_worth >= 0)
);

create index collections_user_id_idx on public.collections (user_id);
create index collection_items_user_collection_idx
  on public.collection_items (user_id, collection_id);
create index worth_history_user_recorded_idx
  on public.worth_history (user_id, recorded_at desc);

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

revoke all on function public.set_updated_at() from public, anon, authenticated;

create trigger profiles_set_updated_at
before update on public.profiles
for each row execute function public.set_updated_at();

create trigger collections_set_updated_at
before update on public.collections
for each row execute function public.set_updated_at();

create trigger collection_items_set_updated_at
before update on public.collection_items
for each row execute function public.set_updated_at();

alter table public.profiles enable row level security;
alter table public.collections enable row level security;
alter table public.collection_items enable row level security;
alter table public.worth_history enable row level security;

create policy "Users manage their own profile"
  on public.profiles for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "Users manage their own collections"
  on public.collections for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "Users manage their own collection items"
  on public.collection_items for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "Users manage their own worth history"
  on public.worth_history for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

revoke all on public.profiles, public.collections, public.collection_items, public.worth_history
  from anon, authenticated;
grant select, insert, update, delete
  on public.profiles, public.collections, public.collection_items, public.worth_history
  to authenticated;
grant select on public.profiles to service_role;

create or replace function public.restore_collechive_data(p_data jsonb)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_collection jsonb;
  v_item jsonb;
  v_history jsonb;
begin
  if v_user_id is null then
    raise exception 'Sign in is required to restore a backup.';
  end if;
  if jsonb_typeof(p_data->'cols') is distinct from 'array' then
    raise exception 'Backup collections must be an array.';
  end if;

  update public.profiles
  set display_name = coalesce(p_data->>'profile', display_name),
      currency = coalesce(p_data->>'currency', currency)
  where user_id = v_user_id;

  delete from public.collections where user_id = v_user_id;
  delete from public.worth_history where user_id = v_user_id;

  for v_collection in
    select value from jsonb_array_elements(p_data->'cols')
  loop
    insert into public.collections (id, user_id, name, description, cover_data)
    values (
      (v_collection->>'id')::uuid,
      v_user_id,
      v_collection->>'name',
      coalesce(v_collection->>'desc', ''),
      coalesce(v_collection->>'cover', '')
    );

    for v_item in
      select value
      from jsonb_array_elements(coalesce(v_collection->'items', '[]'::jsonb))
    loop
      insert into public.collection_items (
        id, collection_id, user_id, name, category, item_condition,
        quantity, paid_each, worth_each, notes, added_at,
        for_sale, sale_price, sale_currency
      )
      values (
        (v_item->>'id')::uuid,
        (v_collection->>'id')::uuid,
        v_user_id,
        v_item->>'name',
        v_item->>'cat',
        v_item->>'cond',
        coalesce((v_item->>'qty')::integer, 1),
        coalesce((v_item->>'paid')::numeric, 0),
        coalesce((v_item->>'value')::numeric, 0),
        coalesce(v_item->>'notes', ''),
        coalesce(
          to_timestamp((v_item->>'added')::double precision / 1000),
          now()
        ),
        coalesce((v_item->>'forSale')::boolean, false),
        nullif(v_item->>'salePrice', '')::numeric,
        case
          when v_item->>'saleCurrency' in ('USD', 'PHP', 'EUR', 'GBP', 'JPY')
            then v_item->>'saleCurrency'
          else 'USD'
        end
      );
    end loop;
  end loop;

  for v_history in
    select value
    from jsonb_array_elements(coalesce(p_data->'history', '[]'::jsonb))
  loop
    insert into public.worth_history (id, user_id, recorded_at, total_worth)
    values (
      (v_history->>'id')::uuid,
      v_user_id,
      to_timestamp((v_history->>'t')::double precision / 1000),
      (v_history->>'v')::numeric
    );
  end loop;
end;
$$;

revoke all on function public.restore_collechive_data(jsonb) from public, anon;
grant execute on function public.restore_collechive_data(jsonb) to authenticated;

-- Marketplace listings and Stripe Connect sales.
alter table public.profiles
  add column if not exists stripe_connect_account_id text,
  add column if not exists stripe_charges_enabled boolean not null default false,
  add column if not exists stripe_details_submitted boolean not null default false;

alter table public.collection_items
  add column if not exists for_sale boolean not null default false,
  add column if not exists sale_price numeric(12, 2),
  add column if not exists sale_currency text not null default 'USD'
    check (sale_currency in ('USD', 'PHP', 'EUR', 'GBP', 'JPY'));

alter table public.collection_items
  drop constraint if exists collection_items_quantity_check;
alter table public.collection_items
  add constraint collection_items_quantity_check
  check (quantity between 0 and 9999);

alter table public.collection_items
  drop constraint if exists collection_items_sale_price_check;
alter table public.collection_items
  add constraint collection_items_sale_price_check
  check (
    (not for_sale or sale_price is not null) and
    (sale_price is null or
      (sale_price > 0 and (sale_currency <> 'JPY' or sale_price = trunc(sale_price))))
  );

-- Connected account identifiers and payout state are only writable by server functions.
revoke update on public.profiles from authenticated;
grant update (username, display_name, currency) on public.profiles to authenticated;
revoke insert on public.profiles from authenticated;
grant insert (user_id, username, display_name) on public.profiles to authenticated;

create table public.marketplace_orders (
  id uuid primary key default gen_random_uuid(),
  stripe_session_id text unique,
  item_id uuid not null references public.collection_items (id) on delete restrict,
  item_name text not null,
  seller_id uuid not null references auth.users (id) on delete restrict,
  buyer_id uuid not null references auth.users (id) on delete restrict,
  quantity integer not null check (quantity > 0),
  amount_total numeric(12, 2) not null check (amount_total > 0),
  currency text not null check (currency in ('USD', 'PHP', 'EUR', 'GBP', 'JPY')),
  status text not null default 'reserved'
    check (status in ('reserved', 'paid', 'expired')),
  stripe_payment_intent text,
  buyer_email text,
  shipping_address jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (seller_id <> buyer_id)
);

create index marketplace_orders_seller_created_idx
  on public.marketplace_orders (seller_id, created_at desc);
create index marketplace_orders_buyer_created_idx
  on public.marketplace_orders (buyer_id, created_at desc);
create index collection_items_marketplace_idx
  on public.collection_items (added_at desc)
  where for_sale and sale_price is not null and quantity > 0;

create trigger marketplace_orders_set_updated_at
before update on public.marketplace_orders
for each row execute function public.set_updated_at();

alter table public.marketplace_orders enable row level security;
create policy "Buyers and sellers can view their orders"
  on public.marketplace_orders for select to authenticated
  using ((select auth.uid()) in (buyer_id, seller_id));

revoke all on public.marketplace_orders from anon, authenticated;
grant select on public.marketplace_orders to authenticated;
grant select, update on public.collection_items to service_role;
grant update (stripe_connect_account_id, stripe_charges_enabled, stripe_details_submitted)
  on public.profiles to service_role;
grant select, insert, update on public.marketplace_orders to service_role;

create or replace function public.browse_marketplace()
returns table (
  id uuid,
  name text,
  category text,
  item_condition text,
  quantity integer,
  sale_price numeric,
  sale_currency text,
  seller_name text,
  collection_name text
)
language sql
stable
security definer
set search_path = ''
as $$
  select i.id, i.name, i.category, i.item_condition, i.quantity,
         i.sale_price, i.sale_currency, coalesce(p.username, 'Collector'),
         c.name
  from public.collection_items i
  join public.collections c on c.id = i.collection_id
  join public.profiles p on p.user_id = i.user_id
  where i.for_sale and i.sale_price is not null and i.quantity > 0
  order by i.added_at desc;
$$;

revoke all on function public.browse_marketplace() from public;
grant execute on function public.browse_marketplace() to anon, authenticated;

create or replace function public.reserve_marketplace_item(
  p_item_id uuid,
  p_quantity integer
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_buyer_id uuid := auth.uid();
  v_item public.collection_items%rowtype;
  v_order_id uuid;
begin
  if v_buyer_id is null then
    raise exception 'Sign in is required to buy an item.';
  end if;
  if p_quantity is null or p_quantity < 1 or p_quantity > 99 then
    raise exception 'Choose a quantity between 1 and 99.';
  end if;

  update public.collection_items
  set quantity = quantity - p_quantity
  where id = p_item_id
    and user_id <> v_buyer_id
    and for_sale
    and sale_price is not null
    and quantity >= p_quantity
  returning * into v_item;

  if not found then
    raise exception 'This listing is unavailable or does not have enough stock.';
  end if;

  insert into public.marketplace_orders (
    item_id, item_name, seller_id, buyer_id, quantity, amount_total, currency
  )
  values (
    v_item.id, v_item.name, v_item.user_id, v_buyer_id, p_quantity,
    v_item.sale_price * p_quantity, v_item.sale_currency
  )
  returning id into v_order_id;

  return v_order_id;
end;
$$;

revoke all on function public.reserve_marketplace_item(uuid, integer) from public, anon;
grant execute on function public.reserve_marketplace_item(uuid, integer) to authenticated;

create or replace function public.release_marketplace_order(
  p_order_id uuid,
  p_session_id text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_item_id uuid;
  v_quantity integer;
begin
  update public.marketplace_orders
  set status = 'expired'
  where id = p_order_id
    and status = 'reserved'
    and (p_session_id is null or stripe_session_id = p_session_id)
  returning item_id, quantity into v_item_id, v_quantity;

  if found then
    update public.collection_items
    set quantity = quantity + v_quantity
    where id = v_item_id;
  end if;
end;
$$;

revoke all on function public.release_marketplace_order(uuid, text) from public, anon, authenticated;
grant execute on function public.release_marketplace_order(uuid, text) to service_role;

create or replace function public.complete_marketplace_order(
  p_session_id text,
  p_payment_intent text,
  p_buyer_email text,
  p_shipping_address jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.marketplace_orders
  set status = 'paid',
      stripe_payment_intent = p_payment_intent,
      buyer_email = p_buyer_email,
      shipping_address = p_shipping_address
  where stripe_session_id = p_session_id
    and status = 'reserved';
end;
$$;

revoke all on function public.complete_marketplace_order(text, text, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.complete_marketplace_order(text, text, text, jsonb)
  to service_role;

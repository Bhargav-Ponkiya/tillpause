create table if not exists customers (
  id uuid primary key,
  name text not null,
  email text not null
);

create table if not exists orders (
  id text primary key,
  customer_id uuid not null references customers,
  delivered_at timestamptz
);

create table if not exists order_items (
  order_id text not null references orders,
  sku text not null,
  name text not null,
  price_cents integer not null check (price_cents > 0),
  primary key (order_id, sku)
);

create table if not exists requests (
  id uuid primary key,
  customer_id uuid not null references customers,
  message text not null,
  country text,
  status text not null default 'received' check (status in ('received', 'working', 'waiting', 'done', 'failed')),
  execution_id text,
  reading jsonb,
  decision jsonb,
  facts jsonb,
  reply text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists requests_customer on requests (customer_id);
create index if not exists requests_open on requests (updated_at) where status not in ('done', 'failed');

create table if not exists approvals (
  id uuid primary key,
  request_id uuid not null unique references requests,
  order_id text not null references orders,
  skus text[] not null,
  amount_cents integer not null check (amount_cents > 0),
  -- Set once the waiting run has told the service how to wake it.
  resume_url text,
  expires_at timestamptz not null,
  decision text check (decision in ('approve', 'reject', 'expired', 'cancelled')),
  decided_at timestamptz,
  resumed_at timestamptz,
  check ((decision is null) = (decided_at is null))
);

-- One refund per request, so a retried step cannot pay twice.
create table if not exists refunds (
  id uuid primary key,
  request_id uuid not null unique references requests,
  customer_id uuid not null references customers,
  order_id text not null references orders,
  approval_id uuid unique references approvals,
  amount_cents integer not null check (amount_cents > 0),
  created_at timestamptz not null default now()
);

-- One refund per item, whatever the code above does.
create table if not exists refund_items (
  refund_id uuid not null references refunds,
  order_id text not null,
  sku text not null,
  primary key (order_id, sku),
  foreign key (order_id, sku) references order_items
);

create table if not exists audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default clock_timestamp(),
  request_id uuid references requests,
  actor text not null check (actor in ('customer', 'model', 'rules', 'manager', 'workflow', 'service')),
  event text not null,
  detail jsonb not null default '{}'
);
create index if not exists audit_request on audit_log (request_id, id);
create index if not exists audit_event on audit_log (event, at);

create or replace function audit_is_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'audit_log is append-only';
end $$;
create or replace trigger audit_no_change before update or delete on audit_log for each row execute function audit_is_append_only();
create or replace trigger audit_no_truncate before truncate on audit_log for each statement execute function audit_is_append_only();

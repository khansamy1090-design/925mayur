-- Silverdesk PostgreSQL Schema (NUMERIC exact decimals — zero floating point money/weights)
-- Run 001 -> 002 -> 003 in order inside your isolated test or production Supabase SQL Editor.

create extension if not exists pgcrypto;

-- 1. Workspaces & Locations
create table if not exists public.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null default '',
  revision bigint not null default 1,
  owner_only_mode boolean not null default true,
  approved_device_mode boolean not null default false,
  max_approved_devices integer not null default 4 check (max_approved_devices between 1 and 20),
  mfa_required boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.locations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null check (name in ('Showroom', 'Warehouse')),
  unique (workspace_id, name)
);

-- 2. Company Profile & Private Logo Versions
create table if not exists public.company_profiles (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  company_name text not null default '',
  mobile text not null default '',
  email text not null default '',
  website text not null default '',
  gstin text not null default '',
  pan text not null default '',
  address text not null default '',
  invoice_note text not null default '',
  logo_storage_path text,
  logo_mime text,
  logo_version integer not null default 0,
  version integer not null default 1,
  updated_at timestamptz not null default now()
);

create table if not exists public.logo_versions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  version integer not null,
  storage_path text not null,
  mime_type text not null check (mime_type in ('image/png','image/jpeg','image/webp')),
  byte_size integer not null check (byte_size > 0 and byte_size <= 1572864),
  uploaded_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  unique (workspace_id, version)
);

-- 3. Authenticated Memberships & Permissions (strictly separate from Staff master!)
create table if not exists public.workspace_members (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  code text not null, -- U-101
  full_name text not null,
  email text not null,
  role text not null check (role in ('Owner','Staff','Accountant')),
  status text not null default 'Active' check (status in ('Active','Inactive')),
  modules text[] not null default array[]::text[],
  is_owner boolean not null default false,
  mfa_enabled boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, code),
  unique (workspace_id, email)
);

-- 4. Approved Devices (server-bound durable session authorization)
create table if not exists public.approved_devices (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  member_id uuid not null references public.workspace_members(id) on delete cascade,
  label text not null,
  token_hash text not null unique,
  last_active_at timestamptz not null default now(),
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

-- 5. User Preferences & Shortcuts
create table if not exists public.user_preferences (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  member_id uuid not null references public.workspace_members(id) on delete cascade,
  pinned_shortcut_ids text[] not null,
  shortcut_keys jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (workspace_id, member_id)
);

-- 6. Atomic Document & Master Sequences (starting at 101 for masters, 1001 for transactions)
create table if not exists public.workspace_sequences (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  tx_seq integer not null default 1000,
  customer_seq integer not null default 100,
  staff_seq integer not null default 100,
  item_seq integer not null default 100,
  packet_seq integer not null default 100,
  user_seq integer not null default 101
);

-- 7. Master Records
create table if not exists public.customers (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  code text not null, -- C-101
  name text not null,
  mobile text not null default '',
  email text not null default '',
  city text not null default '',
  gstin text not null default '',
  address text not null default '',
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, code)
);
create index if not exists idx_customers_ws_name on public.customers(workspace_id, name);

create table if not exists public.staff_members (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  code text not null, -- ST-101
  full_name text not null,
  mobile text not null default '',
  email text not null default '',
  designation text not null,
  location text not null check (location in ('Showroom','Warehouse')),
  address text not null default '',
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, code)
);

create table if not exists public.items (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  item_id_code text not null, -- I-101
  code text not null check (char_length(code) <= 30),
  name text not null,
  category text not null default '',
  default_billing_method text not null check (default_billing_method in ('By weight','Per piece')),
  code_locked boolean not null default false,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, item_id_code),
  unique (workspace_id, code)
);

create table if not exists public.packet_presets (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  code text not null, -- PK-101
  name text not null,
  weight_g numeric(14,3) not null check (weight_g > 0),
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, code),
  unique (workspace_id, name)
);

-- 8. Immutable Transactions Ledger
create table if not exists public.transactions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  reference text not null,
  seq_number integer not null,
  type text not null,
  business_date date not null,
  created_at timestamptz not null default now(),
  location text not null check (location in ('Showroom','Warehouse')),
  party_id uuid references public.customers(id),
  party_snapshot jsonb,
  company_snapshot jsonb not null,
  remarks text not null default '' check (char_length(remarks) <= 300),
  payment_mode text check (payment_mode is null or payment_mode in ('Cash','UPI','Bank transfer','Card','Cheque')),
  advance_kind text check (advance_kind is null or advance_kind in ('silver_metal','making_charges')),
  settlement_method text check (settlement_method is null or settlement_method in ('physical_silver','cash_against_silver')),
  gross_g numeric(14,3) not null default 0,
  packet_total_g numeric(14,3) not null default 0,
  total_actual_g numeric(14,3) not null default 0,
  unpriced_actual_g numeric(14,3) not null default 0,
  unpriced_fine_g numeric(14,3) not null default 0,
  fine_g numeric(14,3) not null default 0,
  physical_fine_in_g numeric(14,3) not null default 0,
  physical_fine_out_g numeric(14,3) not null default 0,
  silver_amount numeric(16,2) not null default 0,
  making_charges numeric(16,2) not null default 0,
  piece_amount numeric(16,2) not null default 0,
  courier numeric(16,2) not null default 0,
  priced_silver_paid numeric(16,2) not null default 0,
  rate_cut_amount numeric(16,2) not null default 0,
  rate_cut_rate numeric(16,4) not null default 0,
  rate_cut_weight_g numeric(14,3) not null default 0,
  cash_in numeric(16,2) not null default 0,
  cash_out numeric(16,2) not null default 0,
  total_amount numeric(16,2) not null default 0,
  total_qty integer not null default 0,
  linked_invoice_id uuid references public.transactions(id),
  reason_for_expense text,
  is_reversal boolean not null default false,
  reversal_of_tx_id uuid references public.transactions(id),
  reversed_by_tx_id uuid references public.transactions(id),
  reversal_reason text,
  actor_member_id uuid references public.workspace_members(id),
  actor_name text not null,
  idempotency_key text not null,
  unique (workspace_id, reference),
  unique (workspace_id, idempotency_key)
);
create index if not exists idx_tx_ws_date on public.transactions(workspace_id, business_date, seq_number);
create index if not exists idx_tx_ws_party on public.transactions(workspace_id, party_id, business_date);
create index if not exists idx_tx_ws_loc on public.transactions(workspace_id, location, business_date);

create table if not exists public.invoice_lines (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  transaction_id uuid not null references public.transactions(id) on delete restrict,
  line_order integer not null,
  item_id uuid not null references public.items(id),
  item_code text not null,
  item_name text not null,
  category_snapshot text not null,
  qty integer not null check (qty > 0),
  billing_method text not null check (billing_method in ('By weight','Per piece')),
  gross_g numeric(14,3) not null default 0,
  packet_total_g numeric(14,3) not null default 0,
  actual_g numeric(14,3) not null default 0,
  purity_pct numeric(7,3) not null default 100,
  fine_g numeric(14,3) not null default 0,
  silver_rate numeric(16,4) not null default 0,
  silver_rate_entered boolean not null default false,
  silver_gross numeric(16,2) not null default 0,
  silver_discount numeric(16,2) not null default 0,
  silver_amount numeric(16,2) not null default 0,
  making_rate numeric(16,4) not null default 0,
  making_gross numeric(16,2) not null default 0,
  making_discount numeric(16,2) not null default 0,
  making_amount numeric(16,2) not null default 0,
  unit_price numeric(16,2) not null default 0,
  piece_amount numeric(16,2) not null default 0,
  physical_lot_id uuid,
  physical_actual_g numeric(14,3) not null default 0,
  physical_fine_g numeric(14,3) not null default 0,
  line_total numeric(16,2) not null default 0
);
create index if not exists idx_lines_tx on public.invoice_lines(transaction_id);
create index if not exists idx_lines_item on public.invoice_lines(workspace_id, item_id);

create table if not exists public.invoice_line_packets (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  invoice_line_id uuid not null references public.invoice_lines(id) on delete restrict,
  preset_id uuid references public.packet_presets(id),
  preset_name text,
  weight_each_g numeric(14,3) not null check (weight_each_g > 0),
  count integer not null check (count > 0),
  total_g numeric(14,3) not null check (total_g > 0)
);

-- 9. Idempotency Records & Append-Only Audit Events
create table if not exists public.idempotency_records (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  idempotency_key text not null,
  payload_hash text not null,
  transaction_id uuid references public.transactions(id),
  created_at timestamptz not null default now(),
  primary key (workspace_id, idempotency_key)
);

create table if not exists public.audit_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  business_date date not null default current_date,
  actor_member_id uuid references public.workspace_members(id),
  actor_name text not null,
  action text not null,
  record_ref text not null,
  location text not null,
  reason text not null default '',
  details text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists idx_audit_ws_time on public.audit_events(workspace_id, created_at desc);

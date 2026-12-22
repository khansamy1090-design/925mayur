-- Silverdesk WhatsApp & n8n Integration Schema (Migration 004)
-- Review carefully before running in your isolated test or production Supabase SQL Editor.
-- All WhatsApp operational tables are strictly tenant-scoped (workspace_id) and mode-separated ('test' | 'live').
-- Private financial tables (transactions, invoice_lines, payments, ledger) are NEVER mutated by WhatsApp webhooks.

-- 1. Server-controlled phone_number_id -> tenant + mode mapping (no client writes)
create table if not exists public.whatsapp_phone_mappings (
  phone_number_id text primary key,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  mode text not null check (mode in ('test', 'live')),
  active boolean not null default true,
  label text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_wa_phone_map_ws on public.whatsapp_phone_mappings(workspace_id, mode);

-- 2. Customer WhatsApp Consent & Suppression Metadata (separate from immutable ledger!)
-- Stores current opt-in/opt-out, phone verification, staff pause, and authorization state.
create table if not exists public.whatsapp_customer_consents (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete cascade,
  whatsapp_number text not null, -- E.164 e.g. +919876543210
  phone_verified boolean not null default false,
  whatsapp_opt_in boolean not null default false,
  opted_out boolean not null default false,
  opted_out_at timestamptz,
  authorized boolean not null default true,
  bot_paused boolean not null default false,
  bot_paused_at timestamptz,
  bot_paused_reason text not null default '',
  bot_paused_by_member_id uuid references public.workspace_members(id),
  updated_at timestamptz not null default now(),
  primary key (workspace_id, customer_id)
);
create index if not exists idx_wa_consents_ws_number on public.whatsapp_customer_consents(workspace_id, whatsapp_number);

-- Phone-level suppression list (ensures STOP suppresses future messages even across unlinked/ambiguous numbers)
create table if not exists public.whatsapp_suppressions (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  mode text not null check (mode in ('test', 'live')),
  whatsapp_number text not null, -- E.164
  opted_out boolean not null default false,
  bot_paused boolean not null default false,
  pause_reason text not null default '',
  source_message_id text,
  updated_at timestamptz not null default now(),
  primary key (workspace_id, mode, whatsapp_number)
);

-- 3. Independent Verified Customer Sessions (created ONLY via secure non-WhatsApp channels)
-- Never create or extend rows here from whatsapp.inbound chat messages.
create table if not exists public.whatsapp_customer_sessions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  mode text not null check (mode in ('test', 'live')),
  customer_id uuid not null references public.customers(id) on delete cascade,
  whatsapp_number text not null, -- E.164 bound to the verified customer
  verification_channel text not null check (verification_channel in ('portal_auth', 'in_store_verified', 'staff_approved_device', 'oauth_verified')),
  verified_at timestamptz not null default now(),
  verified_until timestamptz not null,
  revoked_at timestamptz,
  check (verified_until > verified_at)
);
create index if not exists idx_wa_cust_sessions_lookup
  on public.whatsapp_customer_sessions(workspace_id, mode, customer_id, whatsapp_number, verified_until desc);

-- 4. Durable Outbound Invoice Dispatch Jobs
-- Uniquely keyed by (workspace_id, invoice_id, environment) to prevent duplicate sends.
create table if not exists public.whatsapp_dispatch_jobs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  invoice_id text not null check (invoice_id ~ '^[A-Za-z0-9_-]+$'),
  transaction_id uuid not null references public.transactions(id) on delete restrict,
  invoice_number text not null,
  environment text not null check (environment in ('test', 'live')),
  customer_id uuid not null references public.customers(id) on delete restrict,
  customer_name text not null,
  whatsapp_number text, -- redacted in logs; kept server-side for dispatch reconciliation
  phone_verified boolean not null default false,
  whatsapp_opt_in boolean not null default false,
  currency text not null default 'INR' check (currency = 'INR'),
  total_paise bigint not null,
  paid_paise bigint not null,
  due_paise bigint not null,
  pdf_sha256 text,
  pdf_expires_at timestamptz,
  status text not null check (status in (
    'pending',
    'preview',
    'accepted',
    'rejected',
    'duplicate_attempt',
    'unconfirmed',
    'cancelled',
    'needs_staff_review'
  )),
  delivery_status text check (delivery_status is null or delivery_status in ('sent', 'delivered', 'read', 'failed')),
  delivery_status_at timestamptz,
  delivery_error_code text,
  provider_message_id text,
  reconciliation_required boolean not null default false,
  reconciliation_note text not null default '',
  staff_review_reason text not null default '',
  last_http_status integer,
  last_error_code text,
  attempts integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, invoice_id, environment)
);
create unique index if not exists idx_wa_jobs_provider_msg
  on public.whatsapp_dispatch_jobs(workspace_id, environment, provider_message_id)
  where provider_message_id is not null;
create index if not exists idx_wa_jobs_customer_status
  on public.whatsapp_dispatch_jobs(workspace_id, customer_id, status);

-- 5. Inbound Webhook Idempotency Log (NO raw chat, NO PDF URLs, NO financial payloads cached past expiry)
create table if not exists public.whatsapp_inbound_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  mode text not null check (mode in ('test', 'live')),
  event text not null check (event in ('whatsapp.inbound')),
  phone_number_id text not null,
  message_id text not null,
  event_timestamp bigint not null check (event_timestamp > 0), -- Unix seconds
  intent text not null check (intent in ('balance','invoice','payment','order','rate','menu','thanks','other','human','stop')),
  verified boolean not null default false,
  authorized boolean not null default false,
  bot_paused boolean not null default false,
  response_expires_at timestamptz, -- Never serve cached private answers past this timestamp
  safe_response_cache jsonb, -- Cleared/ignored once response_expires_at <= now()
  created_at timestamptz not null default now(),
  unique (workspace_id, mode, event, message_id)
);
create index if not exists idx_wa_inbound_expiry
  on public.whatsapp_inbound_events(response_expires_at)
  where safe_response_cache is not null;

-- 6. Delivery Status Receipts (Idempotent by tenant, mode, event, message_id, status, timestamp)
create table if not exists public.whatsapp_status_receipts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  mode text not null check (mode in ('test', 'live')),
  event text not null check (event = 'whatsapp.status'),
  phone_number_id text not null,
  message_id text not null, -- provider_message_id
  event_timestamp bigint not null check (event_timestamp > 0), -- Unix seconds
  status text not null check (status in ('sent', 'delivered', 'read', 'failed')),
  error_code text,
  dispatch_job_id uuid references public.whatsapp_dispatch_jobs(id) on delete set null,
  reconciled boolean not null default false,
  created_at timestamptz not null default now(),
  unique (workspace_id, mode, event, message_id, status, event_timestamp)
);
create index if not exists idx_wa_receipts_reconcile
  on public.whatsapp_status_receipts(workspace_id, mode, message_id)
  where reconciled = false;

-- 7. Staff Handoff Tasks (created on 'human' intent & staff review escalations)
create table if not exists public.whatsapp_staff_tasks (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  mode text not null check (mode in ('test', 'live')),
  customer_id uuid references public.customers(id) on delete set null,
  whatsapp_number text not null,
  source_message_id text,
  reason text not null check (reason in ('human_handoff', 'invoice_review')),
  invoice_id text,
  notes text not null default '',
  status text not null default 'open' check (status in ('open', 'in_progress', 'resolved')),
  assigned_member_id uuid references public.workspace_members(id),
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);
create index if not exists idx_wa_tasks_ws_status on public.whatsapp_staff_tasks(workspace_id, mode, status, created_at desc);

-- 8. Approved Public Silver Rates (for 'rate' intent — never invent rates)
create table if not exists public.approved_silver_rates (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  purity text not null, -- e.g. '99.9', '92.5'
  rate_paise_per_gram bigint not null check (rate_paise_per_gram > 0),
  approved boolean not null default false,
  approved_by_member_id uuid references public.workspace_members(id),
  as_of timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists idx_approved_rates_ws_asof
  on public.approved_silver_rates(workspace_id, as_of desc)
  where approved = true;

-- 9. Customer Order Fulfillment Status (read-only for 'order' intent)
create table if not exists public.customer_orders (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  mode text not null check (mode in ('test', 'live')),
  customer_id uuid not null references public.customers(id) on delete cascade,
  order_ref text not null,
  status text not null check (status in ('received', 'processing', 'ready', 'shipped', 'delivered', 'cancelled')),
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (workspace_id, mode, order_ref)
);
create index if not exists idx_customer_orders_lookup
  on public.customer_orders(workspace_id, mode, customer_id, updated_at desc);

-- 10. Signed PDF Metadata / Revocation (optional tracking; tokens are HMAC-signed with 30-min exp)
create table if not exists public.whatsapp_pdf_media (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  invoice_id text not null check (invoice_id ~ '^[A-Za-z0-9_-]+$'),
  environment text not null check (environment in ('test', 'live')),
  pdf_media_id text not null,
  sha256 text not null,
  updated_at timestamptz not null default now(),
  primary key (workspace_id, invoice_id, environment)
);

-- ===== Row-Level Security (Deny anonymous & direct client writes to webhook/secret tables) =====
alter table public.whatsapp_phone_mappings enable row level security;
alter table public.whatsapp_customer_consents enable row level security;
alter table public.whatsapp_suppressions enable row level security;
alter table public.whatsapp_customer_sessions enable row level security;
alter table public.whatsapp_dispatch_jobs enable row level security;
alter table public.whatsapp_inbound_events enable row level security;
alter table public.whatsapp_status_receipts enable row level security;
alter table public.whatsapp_staff_tasks enable row level security;
alter table public.approved_silver_rates enable row level security;
alter table public.customer_orders enable row level security;
alter table public.whatsapp_pdf_media enable row level security;

-- Authenticated workspace members with Settings module can review operational status & tasks.
-- All webhook ingestion and outbound dispatch mutations run strictly server-side via service_role.
create policy "wa_phone_map_read_settings" on public.whatsapp_phone_mappings for select
  using (public.sd_has_module(workspace_id, 'Settings'));

create policy "wa_consents_read_settings" on public.whatsapp_customer_consents for select
  using (public.sd_has_module(workspace_id, 'Settings') or public.sd_has_module(workspace_id, 'Masters'));

create policy "wa_jobs_read_settings" on public.whatsapp_dispatch_jobs for select
  using (public.sd_has_module(workspace_id, 'Settings'));

create policy "wa_receipts_read_settings" on public.whatsapp_status_receipts for select
  using (public.sd_has_module(workspace_id, 'Settings'));

create policy "wa_tasks_read_settings" on public.whatsapp_staff_tasks for select
  using (public.sd_has_module(workspace_id, 'Settings'));

create policy "wa_rates_read_member" on public.approved_silver_rates for select
  using ((public.sd_current_member(workspace_id)).id is not null);

create policy "wa_rates_write_settings" on public.approved_silver_rates for all
  using (public.sd_has_module(workspace_id, 'Settings'))
  with check (public.sd_has_module(workspace_id, 'Settings'));

create policy "wa_orders_read_member" on public.customer_orders for select
  using ((public.sd_current_member(workspace_id)).id is not null);

-- Explicitly no anon/authenticated write policies on whatsapp_inbound_events,
-- whatsapp_status_receipts, whatsapp_dispatch_jobs, whatsapp_suppressions,
-- whatsapp_customer_sessions, whatsapp_phone_mappings, or whatsapp_pdf_media.
-- They are accessible ONLY to server-side service_role credentials.

-- ===== Atomic Status Reconciliation Helper (Monotonic non-regressing ordering) =====
create or replace function public.sd_wa_status_rank(p_status text)
returns integer
language sql
immutable
as $$
  select case p_status
    when 'sent' then 1
    when 'delivered' then 2
    when 'read' then 3
    when 'failed' then 0
    else -1
  end;
$$;

create or replace function public.sd_wa_record_status_receipt(
  p_workspace_id uuid,
  p_mode text,
  p_phone_number_id text,
  p_message_id text,
  p_timestamp bigint,
  p_status text,
  p_error_code text default null
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_job_id uuid;
  v_cur_status text;
  v_cur_rank integer;
  v_new_rank integer;
  v_reconciled boolean := false;
begin
  -- Find matching dispatch job for this tenant + mode + provider message_id
  select id, delivery_status
    into v_job_id, v_cur_status
    from public.whatsapp_dispatch_jobs
   where workspace_id = p_workspace_id
     and environment = p_mode
     and provider_message_id = p_message_id
   for update;

  if v_job_id is not null then
    v_cur_rank := public.sd_wa_status_rank(coalesce(v_cur_status, ''));
    v_new_rank := public.sd_wa_status_rank(p_status);
    -- Update only if status advances (sent < delivered < read) or marks failed before delivered/read
    if (p_status = 'failed' and v_cur_rank < 2) or (v_new_rank > v_cur_rank) then
      update public.whatsapp_dispatch_jobs
         set delivery_status = p_status,
             delivery_status_at = to_timestamp(p_timestamp),
             delivery_error_code = case when p_status = 'failed' then p_error_code else delivery_error_code end,
             updated_at = now()
       where id = v_job_id;
    end if;
    v_reconciled := true;
  end if;

  insert into public.whatsapp_status_receipts (
    workspace_id, mode, event, phone_number_id, message_id,
    event_timestamp, status, error_code, dispatch_job_id, reconciled
  ) values (
    p_workspace_id, p_mode, 'whatsapp.status', p_phone_number_id, p_message_id,
    p_timestamp, p_status, p_error_code, v_job_id, v_reconciled
  )
  on conflict (workspace_id, mode, event, message_id, status, event_timestamp) do nothing;

  return true;
end;
$$;

revoke all on function public.sd_wa_record_status_receipt(uuid, text, text, text, bigint, text, text) from public;
revoke all on function public.sd_wa_status_rank(text) from public;
-- Grant execute ONLY to service_role (never authenticated/anon clients)
grant execute on function public.sd_wa_record_status_receipt(uuid, text, text, text, bigint, text, text) to service_role;

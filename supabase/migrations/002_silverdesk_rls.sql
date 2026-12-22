-- Silverdesk Row-Level Security Policies (Deny anonymous access; enforce active membership & modules)

create or replace function public.sd_current_member(p_workspace_id uuid)
returns public.workspace_members
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select m.*
  from public.workspace_members m
  where m.workspace_id = p_workspace_id
    and m.user_id = auth.uid()
    and m.status = 'Active'
  limit 1;
$$;

create or replace function public.sd_has_module(p_workspace_id uuid, p_module text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.workspace_members m
    where m.workspace_id = p_workspace_id
      and m.user_id = auth.uid()
      and m.status = 'Active'
      and (m.is_owner = true or p_module = any(m.modules))
  );
$$;

revoke all on function public.sd_current_member(uuid) from public;
revoke all on function public.sd_has_module(uuid, text) from public;
grant execute on function public.sd_current_member(uuid) to authenticated;
grant execute on function public.sd_has_module(uuid, text) to authenticated;

-- Ensure PostgREST API roles can reach public schema tables (access still strictly gated by RLS for authenticated users; anon stays blocked)
grant usage on schema public to authenticated, service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;

-- Enable RLS on every table
alter table public.workspaces enable row level security;
alter table public.locations enable row level security;
alter table public.company_profiles enable row level security;
alter table public.logo_versions enable row level security;
alter table public.workspace_members enable row level security;
alter table public.approved_devices enable row level security;
alter table public.user_preferences enable row level security;
alter table public.workspace_sequences enable row level security;
alter table public.customers enable row level security;
alter table public.staff_members enable row level security;
alter table public.items enable row level security;
alter table public.packet_presets enable row level security;
alter table public.transactions enable row level security;
alter table public.invoice_lines enable row level security;
alter table public.invoice_line_packets enable row level security;
alter table public.idempotency_records enable row level security;
alter table public.audit_events enable row level security;

-- Workspace read (active members only)
drop policy if exists "ws_select_member" on public.workspaces;
create policy "ws_select_member" on public.workspaces for select
  using ((public.sd_current_member(id)).id is not null);

drop policy if exists "loc_select_member" on public.locations;
create policy "loc_select_member" on public.locations for select
  using ((public.sd_current_member(workspace_id)).id is not null);

-- Profile
drop policy if exists "profile_select_member" on public.company_profiles;
create policy "profile_select_member" on public.company_profiles for select
  using ((public.sd_current_member(workspace_id)).id is not null);
drop policy if exists "profile_update_settings" on public.company_profiles;
create policy "profile_update_settings" on public.company_profiles for update
  using (public.sd_has_module(workspace_id, 'Settings'));

-- Members (user reads own record; owner/settings reads all)
drop policy if exists "members_select" on public.workspace_members;
create policy "members_select" on public.workspace_members for select
  using (user_id = auth.uid() or public.sd_has_module(workspace_id, 'Settings'));

-- Preferences (own row only)
drop policy if exists "prefs_own" on public.user_preferences;
create policy "prefs_own" on public.user_preferences for all
  using (member_id = (public.sd_current_member(workspace_id)).id)
  with check (member_id = (public.sd_current_member(workspace_id)).id);

-- Masters
drop policy if exists "customers_read" on public.customers;
create policy "customers_read" on public.customers for select
  using ((public.sd_current_member(workspace_id)).id is not null);
drop policy if exists "customers_write" on public.customers;
create policy "customers_write" on public.customers for all
  using (public.sd_has_module(workspace_id, 'Masters'))
  with check (public.sd_has_module(workspace_id, 'Masters'));

drop policy if exists "staff_read" on public.staff_members;
create policy "staff_read" on public.staff_members for select
  using (public.sd_has_module(workspace_id, 'Masters'));
drop policy if exists "staff_write" on public.staff_members;
create policy "staff_write" on public.staff_members for all
  using (public.sd_has_module(workspace_id, 'Masters'))
  with check (public.sd_has_module(workspace_id, 'Masters'));

drop policy if exists "items_read" on public.items;
create policy "items_read" on public.items for select
  using ((public.sd_current_member(workspace_id)).id is not null);
drop policy if exists "items_write" on public.items;
create policy "items_write" on public.items for all
  using (public.sd_has_module(workspace_id, 'Masters'))
  with check (public.sd_has_module(workspace_id, 'Masters'));

drop policy if exists "packets_read" on public.packet_presets;
create policy "packets_read" on public.packet_presets for select
  using ((public.sd_current_member(workspace_id)).id is not null);
drop policy if exists "packets_write" on public.packet_presets;
create policy "packets_write" on public.packet_presets for all
  using (public.sd_has_module(workspace_id, 'Masters'))
  with check (public.sd_has_module(workspace_id, 'Masters'));

-- Transactions are read via module access and mutated ONLY via SECURITY DEFINER RPC functions (immutable ledger!)
drop policy if exists "tx_read_member" on public.transactions;
create policy "tx_read_member" on public.transactions for select
  using (
    public.sd_has_module(workspace_id, 'Reports')
    or public.sd_has_module(workspace_id, 'Customer ledger')
    or public.sd_has_module(workspace_id, 'Registers')
    or public.sd_has_module(workspace_id, 'Inwards')
    or public.sd_has_module(workspace_id, 'Outwards')
  );

drop policy if exists "lines_read_member" on public.invoice_lines;
create policy "lines_read_member" on public.invoice_lines for select
  using ((public.sd_current_member(workspace_id)).id is not null);
drop policy if exists "line_packets_read_member" on public.invoice_line_packets;
create policy "line_packets_read_member" on public.invoice_line_packets for select
  using ((public.sd_current_member(workspace_id)).id is not null);

-- Append-only Audit Log
drop policy if exists "audit_select_settings" on public.audit_events;
create policy "audit_select_settings" on public.audit_events for select
  using (public.sd_has_module(workspace_id, 'Settings'));

-- Private Storage bucket for company logos (PNG/JPEG/WebP up to 1.5 MB)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('silverdesk-logos', 'silverdesk-logos', false, 1572864, array['image/png','image/jpeg','image/webp'])
on conflict (id) do nothing;

drop policy if exists "logos_auth_read" on storage.objects;
create policy "logos_auth_read" on storage.objects for select to authenticated
  using (
    bucket_id = 'silverdesk-logos'
    and split_part(name, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and (public.sd_current_member(split_part(name, '/', 1)::uuid)).id is not null
  );
drop policy if exists "logos_owner_write" on storage.objects;
create policy "logos_owner_write" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'silverdesk-logos'
    and split_part(name, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and public.sd_has_module(split_part(name, '/', 1)::uuid, 'Settings')
  );
drop policy if exists "logos_owner_delete" on storage.objects;
create policy "logos_owner_delete" on storage.objects for delete to authenticated
  using (
    bucket_id = 'silverdesk-logos'
    and split_part(name, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and public.sd_has_module(split_part(name, '/', 1)::uuid, 'Settings')
  );

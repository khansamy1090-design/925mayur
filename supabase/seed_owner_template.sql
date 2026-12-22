-- Silverdesk Owner Bootstrap Template
-- Replace <OWNER_AUTH_USER_UUID>, <OWNER_EMAIL>, and <OWNER_NAME> with real values
-- AFTER creating the owner user inside Supabase Auth Dashboard.
-- NEVER commit real email addresses, UUIDs, or passwords to source control.

do $$
declare
  v_ws_id uuid;
  v_owner_auth_id uuid := '<OWNER_AUTH_USER_UUID>'::uuid;
begin
  insert into public.workspaces (name, owner_only_mode)
  values ('', true)
  returning id into v_ws_id;

  insert into public.locations (workspace_id, name) values
    (v_ws_id, 'Showroom'),
    (v_ws_id, 'Warehouse');

  insert into public.company_profiles (workspace_id) values (v_ws_id);
  insert into public.workspace_sequences (workspace_id) values (v_ws_id);

  insert into public.workspace_members (
    workspace_id, user_id, code, full_name, email, role, status, modules, is_owner
  ) values (
    v_ws_id,
    v_owner_auth_id,
    'U-101',
    '<OWNER_NAME>',
    '<OWNER_EMAIL>',
    'Owner',
    'Active',
    array['Dashboard','Inwards','Outwards','Payments','Stock','Masters','Customer ledger','Registers','Reports','Settings'],
    true
  );
end $$;

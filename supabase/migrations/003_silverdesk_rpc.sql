-- Silverdesk Atomic Sequences & Reversal RPCs (search_path pinned, row-locked)

create or replace function public.sd_next_tx_ref(p_workspace_id uuid, p_prefix text)
returns table(seq_number integer, reference text)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_seq integer;
begin
  if (public.sd_current_member(p_workspace_id)).id is null then
    raise exception 'Unauthorized workspace access';
  end if;

  update public.workspace_sequences
     set tx_seq = tx_seq + 1
   where workspace_id = p_workspace_id
   returning tx_seq into v_seq;

  if v_seq is null then
    raise exception 'Workspace sequence not initialized';
  end if;

  return query select v_seq, p_prefix || '-' || v_seq::text;
end;
$$;

revoke all on function public.sd_next_tx_ref(uuid, text) from public;
grant execute on function public.sd_next_tx_ref(uuid, text) to authenticated;

-- Note: Full transactional invoice posting & reversal RPC should acquire FOR UPDATE locks
-- on workspace_sequences and affected items in deterministic sorted order to prevent racing last-piece sales.

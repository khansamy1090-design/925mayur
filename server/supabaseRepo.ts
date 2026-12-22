import crypto from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createSupabaseAdminClient, createSupabaseAuthClient, getSupabaseConfig } from './supabase.ts';
import type { SilverdeskWorkspace } from './store.ts';
import type {
  ApprovedDevice,
  AuditEvent,
  BillingMethod,
  CompanySnapshot,
  Customer,
  InvoiceLine,
  InvoiceLinePacket,
  ItemMaster,
  PacketPreset,
  PartySnapshot,
  PaymentMode,
  PhysicalLocation,
  StaffMember,
  SupabaseDbSyncState,
  TransactionRecord,
  TransactionType,
  UserAccount,
  UserPreferences,
} from '../shared/types.ts';
import { DEFAULT_PINNED_IDS, DEFAULT_SHORTCUT_KEYS } from '../shared/constants.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOGO_BUCKET = 'silverdesk-logos';

/** Deterministically map any Silverdesk string ID (e.g. cust_<uuid>, tx_<uuid>, user_owner_101) to a valid PostgreSQL UUID. */
export function toPgUuid(rawId: string | null | undefined): string | null {
  const s = String(rawId || '').trim();
  if (!s) return null;
  if (UUID_RE.test(s)) return s.toLowerCase();
  const afterPrefix = s.replace(/^[a-z]+_/, '');
  if (UUID_RE.test(afterPrefix)) return afterPrefix.toLowerCase();
  const hex = crypto.createHash('sha256').update(`silverdesk:${s}`, 'utf8').digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

// ===== Exact BigInt <-> PostgreSQL NUMERIC decimal conversions (zero float rounding!) =====

export function scaledIntToDecimal(intStr: string | null | undefined, scale: number): string {
  const raw = String(intStr ?? '0').trim();
  if (!raw || raw === '0') return scale > 0 ? `0.${'0'.repeat(scale)}` : '0';
  const neg = raw.startsWith('-');
  const digits = neg ? raw.slice(1) : raw;
  if (!/^\d+$/.test(digits)) return scale > 0 ? `0.${'0'.repeat(scale)}` : '0';
  if (scale <= 0) return neg ? `-${digits}` : digits;
  const padded = digits.padStart(scale + 1, '0');
  const intPart = padded.slice(0, -scale);
  const fracPart = padded.slice(-scale);
  return `${neg ? '-' : ''}${intPart}.${fracPart}`;
}

export function decimalToScaledInt(val: unknown, scale: number): string {
  if (val === null || val === undefined || val === '') return '0';
  const raw = String(val).trim();
  const neg = raw.startsWith('-');
  const unsigned = neg ? raw.slice(1) : raw;
  const match = /^(\d+)(?:\.(\d+))?$/.exec(unsigned);
  if (!match) return '0';
  const intPart = match[1];
  const fracRaw = match[2] || '';
  const fracPadded = fracRaw.slice(0, scale).padEnd(scale, '0');
  const combined = BigInt(`${intPart}${fracPadded}`);
  return (neg && combined > 0n ? -combined : combined).toString();
}

export const mgToPg = (v: string | null | undefined) => scaledIntToDecimal(v, 3);
export const paiseToPg = (v: string | null | undefined) => scaledIntToDecimal(v, 2);
export const milliToPg = (v: string | null | undefined) => scaledIntToDecimal(v, 3);
export const rateScaledToPg = (v: string | null | undefined) => scaledIntToDecimal(v, 4);

export const pgToMg = (v: unknown) => decimalToScaledInt(v, 3);
export const pgToPaise = (v: unknown) => decimalToScaledInt(v, 2);
export const pgToMilli = (v: unknown) => decimalToScaledInt(v, 3);
export const pgToRateScaled = (v: unknown) => decimalToScaledInt(v, 4);

export interface SupabaseSyncProbeResult {
  dbSyncReady: boolean;
  dbSyncState: SupabaseDbSyncState;
  dbSyncMessage: string;
  workspaceId: string | null;
}

function isMissingTableError(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  const code = String(err.code || '');
  const msg = String(err.message || '').toLowerCase();
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    msg.includes('does not exist') ||
    msg.includes('could not find the table') ||
    msg.includes('schema cache')
  );
}

function getDbClient(userAccessToken?: string): { client: SupabaseClient | null; isAdmin: boolean } {
  const admin = createSupabaseAdminClient();
  if (admin) return { client: admin, isAdmin: true };
  if (userAccessToken) {
    const authed = createSupabaseAuthClient(userAccessToken);
    if (authed) return { client: authed, isAdmin: false };
  }
  return { client: null, isAdmin: false };
}

// Track active real workspace UUID in Supabase
let cachedWorkspaceUuid: string | null = null;
let cachedWorkspaceHost: string | null = null;

export function clearSupabaseRepoCache() {
  cachedWorkspaceUuid = null;
  cachedWorkspaceHost = null;
}

function getCachedWorkspaceIdIfMatching(): string | null {
  const cfg = getSupabaseConfig();
  if (!cfg.configured) return null;
  if (cachedWorkspaceHost !== cfg.safeHost) {
    cachedWorkspaceUuid = null;
    cachedWorkspaceHost = cfg.safeHost;
  }
  return cachedWorkspaceUuid;
}

/**
 * Probe whether real Supabase PostgreSQL tables are reachable and writable.
 * Honest result — never reports live_db_sync unless real tables actually respond.
 */
export async function probeSupabaseDatabase(userAccessToken?: string): Promise<SupabaseSyncProbeResult> {
  const cfg = getSupabaseConfig();
  if (!cfg.configured) {
    clearSupabaseRepoCache();
    return {
      dbSyncReady: false,
      dbSyncState: 'not_connected',
      dbSyncMessage: 'Not connected to Supabase yet. Data is currently in local server memory only.',
      workspaceId: null,
    };
  }

  const { client, isAdmin } = getDbClient(userAccessToken);
  if (!client) {
    return {
      dbSyncReady: false,
      dbSyncState: 'needs_service_key',
      dbSyncMessage:
        'Supabase URL & Anon Key are saved, but add your Service Role Key above (server-only) so all dashboard records save directly to PostgreSQL tables.',
      workspaceId: null,
    };
  }

  try {
    const { data, error } = await client.from('workspaces').select('id').limit(1);
    if (error) {
      if (isMissingTableError(error)) {
        return {
          dbSyncReady: false,
          dbSyncState: 'tables_missing',
          dbSyncMessage:
            'Supabase is connected, but database tables are missing. Open "SQL Editor & Setup Guide" below, run Core SQL (1–3 + 5), then press Test connection.',
          workspaceId: null,
        };
      }
      const code = String(error.code || '');
      const msgLower = String(error.message || '').toLowerCase();
      if (code === '42501' || msgLower.includes('permission denied')) {
        return {
          dbSyncReady: false,
          dbSyncState: 'connection_error',
          dbSyncMessage:
            'Supabase tables exist, but PostgreSQL blocked access ("permission denied"). Open "SQL Editor & Setup Guide" below, run Step 2 (RLS Policies) SQL again (it includes the required service_role grants), then press Test connection.',
          workspaceId: null,
        };
      }
      return {
        dbSyncReady: false,
        dbSyncState: 'connection_error',
        dbSyncMessage: `Supabase database check failed: ${error.message}`,
        workspaceId: null,
      };
    }

    let wsId = data && data.length > 0 ? String(data[0].id) : null;
    if (!wsId && isAdmin) {
      wsId = await ensureWorkspaceRow(client);
    }

    if (!wsId) {
      return {
        dbSyncReady: false,
        dbSyncState: 'tables_missing',
        dbSyncMessage:
          'Database tables exist, but no workspace row is initialized yet. Run Step 6 (Owner Seed) SQL or add your Service Role Key for automatic setup.',
        workspaceId: null,
      };
    }

    cachedWorkspaceUuid = wsId;
    cachedWorkspaceHost = cfg.safeHost;
    return {
      dbSyncReady: true,
      dbSyncState: 'live_db_sync',
      dbSyncMessage: 'Live Supabase PostgreSQL sync is active. All records save directly to your Supabase database.',
      workspaceId: wsId,
    };
  } catch (err) {
    return {
      dbSyncReady: false,
      dbSyncState: 'connection_error',
      dbSyncMessage: err instanceof Error ? `Supabase database unreachable: ${err.message}` : 'Supabase database unreachable.',
      workspaceId: null,
    };
  }
}

async function ensureWorkspaceRow(client: SupabaseClient): Promise<string> {
  const existing = await client.from('workspaces').select('id').limit(1);
  if (existing.error) throw new Error(existing.error.message);
  if (existing.data && existing.data.length > 0) {
    return String(existing.data[0].id);
  }

  const created = await client
    .from('workspaces')
    .insert({ name: '', revision: 1, owner_only_mode: true })
    .select('id')
    .single();
  if (created.error || !created.data?.id) {
    throw new Error(created.error?.message || 'Failed to initialize Supabase workspace.');
  }
  const wsId = String(created.data.id);

  // Initialize locations, profile, and sequence rows safely
  await client.from('locations').upsert(
    [
      { workspace_id: wsId, name: 'Showroom' },
      { workspace_id: wsId, name: 'Warehouse' },
    ],
    { onConflict: 'workspace_id,name' }
  );
  await client.from('company_profiles').upsert({ workspace_id: wsId }, { onConflict: 'workspace_id' });
  await client.from('workspace_sequences').upsert({ workspace_id: wsId }, { onConflict: 'workspace_id' });

  return wsId;
}

async function getReadyContext(userAccessToken?: string): Promise<{ client: SupabaseClient; workspaceId: string; isAdmin: boolean } | null> {
  const cfg = getSupabaseConfig();
  if (!cfg.configured) return null;
  const { client, isAdmin } = getDbClient(userAccessToken);
  if (!client) return null;
  let wsId = getCachedWorkspaceIdIfMatching();
  if (!wsId) {
    const probe = await probeSupabaseDatabase(userAccessToken);
    if (!probe.dbSyncReady || !probe.workspaceId) return null;
    wsId = probe.workspaceId;
  }
  return { client, workspaceId: wsId, isAdmin };
}

/**
 * Hydrate an in-memory SilverdeskWorkspace engine directly from live Supabase PostgreSQL rows.
 */
export async function hydrateWorkspaceFromSupabase(
  ws: SilverdeskWorkspace,
  userAccessToken?: string
): Promise<SupabaseSyncProbeResult> {
  const probe = await probeSupabaseDatabase(userAccessToken);
  if (!probe.dbSyncReady || !probe.workspaceId) {
    ws.mode = 'local_preview';
    return probe;
  }
  const { client } = getDbClient(userAccessToken);
  if (!client) return probe;
  const wsId = probe.workspaceId;

  const [
    wsRowRes,
    profRes,
    seqRes,
    custRes,
    staffRes,
    itemRes,
    pktRes,
    membersRes,
    devRes,
    txRes,
    lineRes,
    linePktRes,
    auditRes,
    prefRes,
  ] = await Promise.all([
    client.from('workspaces').select('*').eq('id', wsId).maybeSingle(),
    client.from('company_profiles').select('*').eq('workspace_id', wsId).maybeSingle(),
    client.from('workspace_sequences').select('*').eq('workspace_id', wsId).maybeSingle(),
    client.from('customers').select('*').eq('workspace_id', wsId).order('code', { ascending: true }),
    client.from('staff_members').select('*').eq('workspace_id', wsId).order('code', { ascending: true }),
    client.from('items').select('*').eq('workspace_id', wsId).order('item_id_code', { ascending: true }),
    client.from('packet_presets').select('*').eq('workspace_id', wsId).order('code', { ascending: true }),
    client.from('workspace_members').select('*').eq('workspace_id', wsId).order('code', { ascending: true }),
    client.from('approved_devices').select('*').eq('workspace_id', wsId).order('created_at', { ascending: true }),
    client.from('transactions').select('*').eq('workspace_id', wsId).order('seq_number', { ascending: true }),
    client.from('invoice_lines').select('*').eq('workspace_id', wsId).order('line_order', { ascending: true }),
    client.from('invoice_line_packets').select('*').eq('workspace_id', wsId),
    client.from('audit_events').select('*').eq('workspace_id', wsId).order('created_at', { ascending: false }).limit(500),
    client.from('user_preferences').select('*').eq('workspace_id', wsId),
  ]);

  const firstErr =
    wsRowRes.error ||
    profRes.error ||
    seqRes.error ||
    custRes.error ||
    staffRes.error ||
    itemRes.error ||
    pktRes.error ||
    txRes.error ||
    lineRes.error ||
    linePktRes.error ||
    auditRes.error;
  if (firstErr) {
    return {
      dbSyncReady: false,
      dbSyncState: isMissingTableError(firstErr) ? 'tables_missing' : 'connection_error',
      dbSyncMessage: `Could not read Supabase tables: ${firstErr.message}`,
      workspaceId: wsId,
    };
  }

  await ws.withLock(async () => {
    ws.workspaceId = wsId;
    ws.mode = 'supabase';
    ws.projectHost = getSupabaseConfig().safeHost;

    if (wsRowRes.data) {
      ws.revision = Number(wsRowRes.data.revision || 1);
      ws.lastSyncAt = new Date().toISOString();
      ws.security = {
        ownerOnlyMode: Boolean(wsRowRes.data.owner_only_mode ?? true),
        approvedDeviceMode: Boolean(wsRowRes.data.approved_device_mode ?? false),
        maxApprovedDevices: Number(wsRowRes.data.max_approved_devices ?? 4),
        mfaRequired: Boolean(wsRowRes.data.mfa_required ?? false),
      };
    }

    if (seqRes.data) {
      ws.setSequences({
        txSeq: Number(seqRes.data.tx_seq ?? 1000),
        customerSeq: Number(seqRes.data.customer_seq ?? 100),
        staffSeq: Number(seqRes.data.staff_seq ?? 100),
        itemSeq: Number(seqRes.data.item_seq ?? 100),
        packetSeq: Number(seqRes.data.packet_seq ?? 100),
        userSeq: Number(seqRes.data.user_seq ?? 101),
      });
    }

    // Profile + download private logo from Supabase Storage if present
    if (profRes.data) {
      let logoDataUrl: string | null = null;
      const logoPath = profRes.data.logo_storage_path ? String(profRes.data.logo_storage_path) : null;
      const logoMime = profRes.data.logo_mime ? String(profRes.data.logo_mime) : null;
      if (logoPath) {
        try {
          const dl = await client.storage.from(LOGO_BUCKET).download(logoPath);
          if (!dl.error && dl.data) {
            const buf = Buffer.from(await dl.data.arrayBuffer());
            const mime = logoMime || dl.data.type || 'image/png';
            logoDataUrl = `data:${mime};base64,${buf.toString('base64')}`;
          }
        } catch {
          logoDataUrl = null;
        }
      }
      ws.profile = {
        companyName: String(profRes.data.company_name || ''),
        mobile: String(profRes.data.mobile || ''),
        email: String(profRes.data.email || ''),
        website: String(profRes.data.website || ''),
        gstin: String(profRes.data.gstin || ''),
        pan: String(profRes.data.pan || ''),
        address: String(profRes.data.address || ''),
        invoiceNote: String(profRes.data.invoice_note || ''),
        logoDataUrl,
        logoMime,
        logoVersion: Number(profRes.data.logo_version || 0),
        logoUpdatedAt: profRes.data.updated_at ? String(profRes.data.updated_at) : null,
        version: Number(profRes.data.version || 1),
        updatedAt: profRes.data.updated_at ? String(profRes.data.updated_at) : null,
      };
    }

    ws.customers = (custRes.data || []).map(
      (r): Customer => ({
        id: String(r.id),
        code: String(r.code),
        name: String(r.name),
        mobile: String(r.mobile || ''),
        email: String(r.email || ''),
        city: String(r.city || ''),
        gstin: String(r.gstin || ''),
        address: String(r.address || ''),
        version: Number(r.version || 1),
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at),
      })
    );

    ws.staff = (staffRes.data || []).map(
      (r): StaffMember => ({
        id: String(r.id),
        code: String(r.code),
        fullName: String(r.full_name),
        mobile: String(r.mobile || ''),
        email: String(r.email || ''),
        designation: String(r.designation || ''),
        location: (r.location === 'Warehouse' ? 'Warehouse' : 'Showroom') as PhysicalLocation,
        address: String(r.address || ''),
        version: Number(r.version || 1),
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at),
      })
    );

    ws.items = (itemRes.data || []).map(
      (r): ItemMaster => ({
        id: String(r.id),
        itemIdCode: String(r.item_id_code),
        code: String(r.code),
        name: String(r.name),
        category: String(r.category || ''),
        defaultBillingMethod: (r.default_billing_method === 'Per piece' ? 'Per piece' : 'By weight') as BillingMethod,
        codeLocked: Boolean(r.code_locked),
        version: Number(r.version || 1),
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at),
      })
    );

    ws.packets = (pktRes.data || []).map(
      (r): PacketPreset => ({
        id: String(r.id),
        code: String(r.code),
        name: String(r.name),
        weightMg: pgToMg(r.weight_g),
        version: Number(r.version || 1),
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at),
      })
    );

    // Keep owner fallback if workspace_members has no rows yet (e.g. trial login with service role before Step 6)
    if (membersRes.data && membersRes.data.length > 0) {
      ws.users = membersRes.data.map(
        (r): UserAccount => ({
          id: String(r.id),
          code: String(r.code),
          fullName: String(r.full_name),
          email: String(r.email),
          role: (r.role === 'Staff' || r.role === 'Accountant' ? r.role : 'Owner'),
          status: r.status === 'Inactive' ? 'Inactive' : 'Active',
          modules: Array.isArray(r.modules) ? r.modules : [],
          isOwner: Boolean(r.is_owner),
          mfaEnabled: Boolean(r.mfa_enabled),
          provisioned: Boolean(r.user_id),
          createdAt: String(r.created_at),
          updatedAt: String(r.updated_at),
        })
      );
    }

    if (devRes.data) {
      const userEmailById = new Map(ws.users.map((u) => [u.id, u.email]));
      ws.devices = devRes.data.map(
        (r): ApprovedDevice => ({
          id: String(r.id),
          label: String(r.label),
          userId: String(r.member_id || r.user_id || ''),
          userEmail: String(r.user_email || userEmailById.get(String(r.member_id || r.user_id || '')) || ''),
          createdAt: String(r.created_at || r.last_active_at || new Date().toISOString()),
          lastActiveAt: String(r.last_active_at || r.created_at || new Date().toISOString()),
          revokedAt: r.revoked_at ? String(r.revoked_at) : null,
        })
      );
    }

    if (prefRes.data) {
      for (const r of prefRes.data) {
        const uid = String(r.member_id);
        ws.preferencesByUser.set(uid, {
          pinnedShortcutIds: Array.isArray(r.pinned_shortcut_ids) ? r.pinned_shortcut_ids : [...DEFAULT_PINNED_IDS],
          shortcutKeys: (r.shortcut_keys && typeof r.shortcut_keys === 'object') ? r.shortcut_keys : { ...DEFAULT_SHORTCUT_KEYS },
          updatedAt: r.updated_at ? String(r.updated_at) : null,
        });
      }
    }

    // Group packets by invoice_line_id
    const pktsByLine = new Map<string, InvoiceLinePacket[]>();
    for (const r of linePktRes.data || []) {
      const lid = String(r.invoice_line_id);
      const list = pktsByLine.get(lid) || [];
      list.push({
        id: String(r.id),
        presetId: r.preset_id ? String(r.preset_id) : null,
        presetName: r.preset_name ? String(r.preset_name) : null,
        weightEachMg: pgToMg(r.weight_g ?? r.weight_each_g),
        count: Number(r.count || 0),
        totalMg: pgToMg(r.total_g),
      });
      pktsByLine.set(lid, list);
    }

    // Group lines by transaction_id
    const linesByTx = new Map<string, InvoiceLine[]>();
    for (const r of lineRes.data || []) {
      const tid = String(r.transaction_id);
      const lid = String(r.id);
      const list = linesByTx.get(tid) || [];
      list.push({
        id: lid,
        lineOrder: Number(r.line_order ?? list.length),
        itemId: String(r.item_id),
        itemCode: String(r.item_code),
        itemName: String(r.item_name),
        categorySnapshot: String(r.category_snapshot || ''),
        qty: Number(r.qty || 1),
        billingMethod: (r.billing_method === 'Per piece' ? 'Per piece' : 'By weight') as BillingMethod,
        grossMg: pgToMg(r.gross_g),
        packetTotalMg: pgToMg(r.packet_total_g),
        actualMg: pgToMg(r.actual_g),
        purityMilli: pgToMilli(r.purity_pct),
        fineMg: pgToMg(r.fine_g),
        silverRateScaled: pgToRateScaled(r.silver_rate),
        silverRateEntered: Boolean(r.silver_rate_entered),
        silverGrossPaise: pgToPaise(r.silver_gross),
        silverDiscountPaise: pgToPaise(r.silver_discount),
        silverAmountPaise: pgToPaise(r.silver_amount),
        makingRateScaled: pgToRateScaled(r.making_rate),
        makingGrossPaise: pgToPaise(r.making_gross),
        makingDiscountPaise: pgToPaise(r.making_discount),
        makingAmountPaise: pgToPaise(r.making_amount),
        unitPricePaise: pgToPaise(r.unit_price),
        pieceAmountPaise: pgToPaise(r.piece_amount),
        physicalLotId: r.physical_lot_id ? String(r.physical_lot_id) : null,
        physicalActualMg: pgToMg(r.physical_actual_g),
        physicalFineMg: pgToMg(r.physical_fine_g),
        lineTotalPaise: pgToPaise(r.line_total),
        packets: pktsByLine.get(lid) || [],
      });
      linesByTx.set(tid, list);
    }

    const txRefById = new Map<string, string>();
    for (const r of txRes.data || []) {
      txRefById.set(String(r.id), String(r.reference));
    }

    ws.transactions = (txRes.data || []).map((r): TransactionRecord => {
      const tid = String(r.id);
      const linkedId = r.linked_invoice_id ? String(r.linked_invoice_id) : null;
      const coSnap = (r.company_snapshot || {}) as CompanySnapshot;
      return {
        id: tid,
        reference: String(r.reference),
        seqNumber: Number(r.seq_number || 0),
        type: String(r.type) as TransactionType,
        businessDate: String(r.business_date),
        createdAt: String(r.created_at),
        location: (r.location === 'Warehouse' ? 'Warehouse' : 'Showroom') as PhysicalLocation,
        partyId: r.party_id ? String(r.party_id) : null,
        partySnapshot: r.party_snapshot ? (r.party_snapshot as PartySnapshot) : null,
        companySnapshot: {
          companyName: coSnap.companyName || ws.profile.companyName || '',
          mobile: coSnap.mobile || '',
          email: coSnap.email || '',
          website: coSnap.website || '',
          gstin: coSnap.gstin || '',
          pan: coSnap.pan || '',
          address: coSnap.address || '',
          invoiceNote: coSnap.invoiceNote || '',
          logoVersion: coSnap.logoVersion || 0,
          logoDataUrl: coSnap.logoDataUrl ?? ws.profile.logoDataUrl,
        },
        remarks: String(r.remarks || ''),
        paymentMode: r.payment_mode ? (String(r.payment_mode) as PaymentMode) : null,
        advanceKind: r.advance_kind ? (String(r.advance_kind) as 'silver_metal' | 'making_charges') : null,
        settlementMethod: r.settlement_method ? (String(r.settlement_method) as 'physical_silver' | 'cash_against_silver') : null,
        grossMg: pgToMg(r.gross_g),
        packetTotalMg: pgToMg(r.packet_total_g),
        totalActualMg: pgToMg(r.total_actual_g),
        unpricedActualMg: pgToMg(r.unpriced_actual_g),
        unpricedFineMg: pgToMg(r.unpriced_fine_g),
        fineMg: pgToMg(r.fine_g),
        physicalFineInMg: pgToMg(r.physical_fine_in_g),
        physicalFineOutMg: pgToMg(r.physical_fine_out_g),
        silverAmountPaise: pgToPaise(r.silver_amount),
        makingChargesPaise: pgToPaise(r.making_charges),
        pieceAmountPaise: pgToPaise(r.piece_amount),
        courierPaise: pgToPaise(r.courier),
        pricedSilverPaidPaise: pgToPaise(r.priced_silver_paid),
        rateCutAmountPaise: pgToPaise(r.rate_cut_amount),
        rateCutRateScaled: pgToRateScaled(r.rate_cut_rate),
        rateCutWeightMg: pgToMg(r.rate_cut_weight_g),
        cashInPaise: pgToPaise(r.cash_in),
        cashOutPaise: pgToPaise(r.cash_out),
        totalAmountPaise: pgToPaise(r.total_amount),
        totalQty: Number(r.total_qty || 0),
        linkedInvoiceId: linkedId,
        linkedInvoiceRef: linkedId ? txRefById.get(linkedId) ?? null : null,
        reasonForExpense: r.reason_for_expense ? String(r.reason_for_expense) : null,
        reversedByTxId: r.reversed_by_tx_id ? String(r.reversed_by_tx_id) : null,
        reversalOfTxId: r.reversal_of_tx_id ? String(r.reversal_of_tx_id) : null,
        reversalReason: r.reversal_reason ? String(r.reversal_reason) : null,
        isReversal: Boolean(r.is_reversal),
        actorUserId: r.actor_member_id ? String(r.actor_member_id) : 'system',
        actorName: String(r.actor_name || 'Owner'),
        idempotencyKey: String(r.idempotency_key || tid),
        lines: linesByTx.get(tid) || [],
        allocationNote: null,
      };
    });

    ws.auditEvents = (auditRes.data || []).map(
      (r): AuditEvent => ({
        id: String(r.id),
        timestamp: String(r.created_at),
        businessDate: String(r.business_date),
        actorUserId: r.actor_member_id ? String(r.actor_member_id) : 'system',
        actorName: String(r.actor_name || 'Owner'),
        action: String(r.action || ''),
        recordRef: String(r.record_ref || ''),
        location: String(r.location || 'All locations'),
        reason: String(r.reason || ''),
        details: String(r.details || ''),
      })
    );
  });

  return probe;
}

// ===== Mutation sync writers (fail loudly on real DB errors — never fake success!) =====

async function syncMetaAndSeq(client: SupabaseClient, workspaceId: string, ws: SilverdeskWorkspace) {
  const seq = ws.getSequences();
  const wsUpd = await client
    .from('workspaces')
    .update({
      name: ws.profile.companyName || '',
      revision: ws.revision,
      owner_only_mode: ws.security.ownerOnlyMode,
      approved_device_mode: ws.security.approvedDeviceMode,
      max_approved_devices: ws.security.maxApprovedDevices,
      mfa_required: ws.security.mfaRequired,
      updated_at: new Date().toISOString(),
    })
    .eq('id', workspaceId);
  if (wsUpd.error) throw new Error(`Supabase workspace update failed: ${wsUpd.error.message}`);

  const seqUpd = await client.from('workspace_sequences').upsert(
    {
      workspace_id: workspaceId,
      tx_seq: seq.txSeq,
      customer_seq: seq.customerSeq,
      staff_seq: seq.staffSeq,
      item_seq: seq.itemSeq,
      packet_seq: seq.packetSeq,
      user_seq: seq.userSeq,
    },
    { onConflict: 'workspace_id' }
  );
  if (seqUpd.error) throw new Error(`Supabase sequence update failed: ${seqUpd.error.message}`);
}

async function resolveActorMemberId(client: SupabaseClient, workspaceId: string, actorUserId: string): Promise<string | null> {
  const candidate = toPgUuid(actorUserId);
  if (candidate) {
    const res = await client
      .from('workspace_members')
      .select('id')
      .eq('workspace_id', workspaceId)
      .eq('id', candidate)
      .maybeSingle();
    if (res.data?.id) return String(res.data.id);
  }
  // When using the built-in trial owner login against a seeded Supabase workspace, link to the Owner member row
  if (actorUserId === 'user_owner_101') {
    const ownerRes = await client
      .from('workspace_members')
      .select('id')
      .eq('workspace_id', workspaceId)
      .eq('is_owner', true)
      .limit(1)
      .maybeSingle();
    if (ownerRes.data?.id) return String(ownerRes.data.id);
  }
  return null;
}

async function syncLatestAudit(client: SupabaseClient, workspaceId: string, ws: SilverdeskWorkspace) {
  const latest = ws.auditEvents[0];
  if (!latest) return;
  const auditId = toPgUuid(latest.id)!;
  const actorMemberId = await resolveActorMemberId(client, workspaceId, latest.actorUserId);
  const ins = await client.from('audit_events').upsert(
    {
      id: auditId,
      workspace_id: workspaceId,
      business_date: latest.businessDate,
      actor_member_id: actorMemberId,
      actor_name: latest.actorName,
      action: latest.action,
      record_ref: latest.recordRef,
      location: latest.location,
      reason: latest.reason,
      details: latest.details,
      created_at: latest.timestamp,
    },
    { onConflict: 'id' }
  );
  if (ins.error) {
    throw new Error(`Supabase audit log write failed: ${ins.error.message}`);
  }
}

export async function persistCustomerToSupabase(ws: SilverdeskWorkspace, c: Customer, token?: string): Promise<boolean> {
  const ctx = await getReadyContext(token);
  if (!ctx) return false;
  const row = {
    id: toPgUuid(c.id)!,
    workspace_id: ctx.workspaceId,
    code: c.code,
    name: c.name,
    mobile: c.mobile,
    email: c.email,
    city: c.city,
    gstin: c.gstin,
    address: c.address,
    version: c.version,
    created_at: c.createdAt,
    updated_at: c.updatedAt,
  };
  const { error } = await ctx.client.from('customers').upsert(row, { onConflict: 'id' });
  if (error) throw new Error(`Failed to save customer in Supabase: ${error.message}`);
  await syncMetaAndSeq(ctx.client, ctx.workspaceId, ws);
  await syncLatestAudit(ctx.client, ctx.workspaceId, ws);
  return true;
}

export async function persistStaffToSupabase(ws: SilverdeskWorkspace, s: StaffMember, token?: string): Promise<boolean> {
  const ctx = await getReadyContext(token);
  if (!ctx) return false;
  const { error } = await ctx.client.from('staff_members').upsert(
    {
      id: toPgUuid(s.id)!,
      workspace_id: ctx.workspaceId,
      code: s.code,
      full_name: s.fullName,
      mobile: s.mobile,
      email: s.email,
      designation: s.designation,
      location: s.location,
      address: s.address,
      version: s.version,
      created_at: s.createdAt,
      updated_at: s.updatedAt,
    },
    { onConflict: 'id' }
  );
  if (error) throw new Error(`Failed to save staff in Supabase: ${error.message}`);
  await syncMetaAndSeq(ctx.client, ctx.workspaceId, ws);
  await syncLatestAudit(ctx.client, ctx.workspaceId, ws);
  return true;
}

export async function persistItemToSupabase(ws: SilverdeskWorkspace, it: ItemMaster, token?: string): Promise<boolean> {
  const ctx = await getReadyContext(token);
  if (!ctx) return false;
  const { error } = await ctx.client.from('items').upsert(
    {
      id: toPgUuid(it.id)!,
      workspace_id: ctx.workspaceId,
      item_id_code: it.itemIdCode,
      code: it.code,
      name: it.name,
      category: it.category,
      default_billing_method: it.defaultBillingMethod,
      code_locked: it.codeLocked,
      version: it.version,
      created_at: it.createdAt,
      updated_at: it.updatedAt,
    },
    { onConflict: 'id' }
  );
  if (error) throw new Error(`Failed to save item in Supabase: ${error.message}`);
  await syncMetaAndSeq(ctx.client, ctx.workspaceId, ws);
  await syncLatestAudit(ctx.client, ctx.workspaceId, ws);
  return true;
}

export async function persistPacketToSupabase(ws: SilverdeskWorkspace, p: PacketPreset, token?: string): Promise<boolean> {
  const ctx = await getReadyContext(token);
  if (!ctx) return false;
  const { error } = await ctx.client.from('packet_presets').upsert(
    {
      id: toPgUuid(p.id)!,
      workspace_id: ctx.workspaceId,
      code: p.code,
      name: p.name,
      weight_g: mgToPg(p.weightMg),
      version: p.version,
      created_at: p.createdAt,
      updated_at: p.updatedAt,
    },
    { onConflict: 'id' }
  );
  if (error) throw new Error(`Failed to save packet preset in Supabase: ${error.message}`);
  await syncMetaAndSeq(ctx.client, ctx.workspaceId, ws);
  await syncLatestAudit(ctx.client, ctx.workspaceId, ws);
  return true;
}

export async function persistProfileToSupabase(ws: SilverdeskWorkspace, token?: string): Promise<boolean> {
  const ctx = await getReadyContext(token);
  if (!ctx) return false;
  const p = ws.profile;
  const { error } = await ctx.client.from('company_profiles').upsert(
    {
      workspace_id: ctx.workspaceId,
      company_name: p.companyName,
      mobile: p.mobile,
      email: p.email,
      website: p.website,
      gstin: p.gstin,
      pan: p.pan,
      address: p.address,
      invoice_note: p.invoiceNote,
      version: p.version,
      updated_at: p.updatedAt || new Date().toISOString(),
    },
    { onConflict: 'workspace_id' }
  );
  if (error) throw new Error(`Failed to save company profile in Supabase: ${error.message}`);
  await syncMetaAndSeq(ctx.client, ctx.workspaceId, ws);
  await syncLatestAudit(ctx.client, ctx.workspaceId, ws);
  return true;
}

export async function persistLogoToSupabase(
  ws: SilverdeskWorkspace,
  dataUrl: string | null,
  mime: string | null,
  token?: string
): Promise<boolean> {
  const ctx = await getReadyContext(token);
  if (!ctx) return false;

  const p = ws.profile;
  let storagePath: string | null = null;

  if (dataUrl && mime) {
    const ext = mime === 'image/jpeg' ? 'jpg' : mime === 'image/webp' ? 'webp' : 'png';
    storagePath = `${ctx.workspaceId}/logo-v${p.logoVersion}.${ext}`;
    const b64 = dataUrl.split(',')[1] || '';
    const buf = Buffer.from(b64, 'base64');

    const up = await ctx.client.storage.from(LOGO_BUCKET).upload(storagePath, buf, {
      contentType: mime,
      upsert: true,
    });
    if (up.error) {
      throw new Error(
        `Failed to upload logo to Supabase Storage bucket "${LOGO_BUCKET}": ${up.error.message}. Make sure you ran Step 5 (Storage Bucket) SQL.`
      );
    }

    await ctx.client.from('logo_versions').upsert(
      {
        workspace_id: ctx.workspaceId,
        version: p.logoVersion,
        storage_path: storagePath,
        mime_type: mime,
        byte_size: buf.length,
      },
      { onConflict: 'workspace_id,version' }
    );
  }

  const { error } = await ctx.client.from('company_profiles').upsert(
    {
      workspace_id: ctx.workspaceId,
      company_name: p.companyName,
      mobile: p.mobile,
      email: p.email,
      website: p.website,
      gstin: p.gstin,
      pan: p.pan,
      address: p.address,
      invoice_note: p.invoiceNote,
      logo_storage_path: storagePath,
      logo_mime: mime,
      logo_version: p.logoVersion,
      version: p.version,
      updated_at: p.logoUpdatedAt || new Date().toISOString(),
    },
    { onConflict: 'workspace_id' }
  );
  if (error) throw new Error(`Failed to save logo metadata in Supabase: ${error.message}`);
  await syncMetaAndSeq(ctx.client, ctx.workspaceId, ws);
  await syncLatestAudit(ctx.client, ctx.workspaceId, ws);
  return true;
}

export async function persistTransactionToSupabase(
  ws: SilverdeskWorkspace,
  tx: TransactionRecord,
  token?: string
): Promise<boolean> {
  const ctx = await getReadyContext(token);
  if (!ctx) return false;

  const txId = toPgUuid(tx.id)!;
  const partyId = tx.partyId ? toPgUuid(tx.partyId) : null;
  const linkedId = tx.linkedInvoiceId ? toPgUuid(tx.linkedInvoiceId) : null;
  const reversalOfId = tx.reversalOfTxId ? toPgUuid(tx.reversalOfTxId) : null;
  const actorMemberId = await resolveActorMemberId(ctx.client, ctx.workspaceId, tx.actorUserId);

  // Strip oversized base64 logos inside transaction snapshots so Postgres rows stay crisp & fast
  const compactCompanySnap: CompanySnapshot = {
    ...tx.companySnapshot,
    logoDataUrl:
      tx.companySnapshot.logoDataUrl && tx.companySnapshot.logoDataUrl.length < 180_000
        ? tx.companySnapshot.logoDataUrl
        : null,
  };

  const { error: txErr } = await ctx.client.from('transactions').upsert(
    {
      id: txId,
      workspace_id: ctx.workspaceId,
      reference: tx.reference,
      seq_number: tx.seqNumber,
      type: tx.type,
      business_date: tx.businessDate,
      created_at: tx.createdAt,
      location: tx.location,
      party_id: partyId,
      party_snapshot: tx.partySnapshot,
      company_snapshot: compactCompanySnap,
      remarks: tx.remarks,
      payment_mode: tx.paymentMode,
      advance_kind: tx.advanceKind,
      settlement_method: tx.settlementMethod,
      gross_g: mgToPg(tx.grossMg),
      packet_total_g: mgToPg(tx.packetTotalMg),
      total_actual_g: mgToPg(tx.totalActualMg),
      unpriced_actual_g: mgToPg(tx.unpricedActualMg),
      unpriced_fine_g: mgToPg(tx.unpricedFineMg),
      fine_g: mgToPg(tx.fineMg),
      physical_fine_in_g: mgToPg(tx.physicalFineInMg),
      physical_fine_out_g: mgToPg(tx.physicalFineOutMg),
      silver_amount: paiseToPg(tx.silverAmountPaise),
      making_charges: paiseToPg(tx.makingChargesPaise),
      piece_amount: paiseToPg(tx.pieceAmountPaise),
      courier: paiseToPg(tx.courierPaise),
      priced_silver_paid: paiseToPg(tx.pricedSilverPaidPaise),
      rate_cut_amount: paiseToPg(tx.rateCutAmountPaise),
      rate_cut_rate: rateScaledToPg(tx.rateCutRateScaled),
      rate_cut_weight_g: mgToPg(tx.rateCutWeightMg),
      cash_in: paiseToPg(tx.cashInPaise),
      cash_out: paiseToPg(tx.cashOutPaise),
      total_amount: paiseToPg(tx.totalAmountPaise),
      total_qty: tx.totalQty,
      linked_invoice_id: linkedId,
      reason_for_expense: tx.reasonForExpense,
      is_reversal: tx.isReversal,
      reversal_of_tx_id: reversalOfId,
      reversed_by_tx_id: tx.reversedByTxId ? toPgUuid(tx.reversedByTxId) : null,
      reversal_reason: tx.reversalReason,
      actor_member_id: actorMemberId,
      actor_name: tx.actorName,
      idempotency_key: tx.idempotencyKey,
    },
    { onConflict: 'id' }
  );
  if (txErr) throw new Error(`Failed to save transaction in Supabase: ${txErr.message}`);

  if (tx.lines.length > 0) {
    const lineRows = tx.lines.map((l, idx) => ({
      id: toPgUuid(l.id)!,
      workspace_id: ctx.workspaceId,
      transaction_id: txId,
      line_order: idx,
      item_id: toPgUuid(l.itemId)!,
      item_code: l.itemCode,
      item_name: l.itemName,
      category_snapshot: l.categorySnapshot,
      qty: l.qty,
      billing_method: l.billingMethod,
      gross_g: mgToPg(l.grossMg),
      packet_total_g: mgToPg(l.packetTotalMg),
      actual_g: mgToPg(l.actualMg),
      purity_pct: milliToPg(l.purityMilli),
      fine_g: mgToPg(l.fineMg),
      silver_rate: rateScaledToPg(l.silverRateScaled),
      silver_rate_entered: l.silverRateEntered,
      silver_gross: paiseToPg(l.silverGrossPaise),
      silver_discount: paiseToPg(l.silverDiscountPaise),
      silver_amount: paiseToPg(l.silverAmountPaise),
      making_rate: rateScaledToPg(l.makingRateScaled),
      making_gross: paiseToPg(l.makingGrossPaise),
      making_discount: paiseToPg(l.makingDiscountPaise),
      making_amount: paiseToPg(l.makingAmountPaise),
      unit_price: paiseToPg(l.unitPricePaise),
      piece_amount: paiseToPg(l.pieceAmountPaise),
      physical_lot_id: l.physicalLotId ? toPgUuid(l.physicalLotId) : null,
      physical_actual_g: mgToPg(l.physicalActualMg),
      physical_fine_g: mgToPg(l.physicalFineMg),
      line_total: paiseToPg(l.lineTotalPaise),
    }));
    const { error: lineErr } = await ctx.client.from('invoice_lines').upsert(lineRows, { onConflict: 'id' });
    if (lineErr) throw new Error(`Failed to save invoice lines in Supabase: ${lineErr.message}`);

    const pktRows = tx.lines.flatMap((l) =>
      (l.packets || []).map((pk) => ({
        id: toPgUuid(pk.id || crypto.randomUUID())!,
        workspace_id: ctx.workspaceId,
        invoice_line_id: toPgUuid(l.id)!,
        preset_id: pk.presetId ? toPgUuid(pk.presetId) : null,
        preset_name: pk.presetName,
        weight_each_g: mgToPg(pk.weightEachMg),
        count: pk.count,
        total_g: mgToPg(pk.totalMg),
      }))
    );
    if (pktRows.length > 0) {
      const { error: pktErr } = await ctx.client.from('invoice_line_packets').upsert(pktRows, { onConflict: 'id' });
      if (pktErr) throw new Error(`Failed to save packet selections in Supabase: ${pktErr.message}`);
    }
  }

  // If this is a reversal, mark the original transaction row in Supabase too
  if (tx.isReversal && reversalOfId) {
    const { error: revUpdErr } = await ctx.client
      .from('transactions')
      .update({ reversed_by_tx_id: txId })
      .eq('id', reversalOfId)
      .eq('workspace_id', ctx.workspaceId);
    if (revUpdErr) throw new Error(`Failed to link reversal in Supabase: ${revUpdErr.message}`);
  }

  // Lock item codes if used
  for (const l of tx.lines) {
    await ctx.client
      .from('items')
      .update({ code_locked: true })
      .eq('id', toPgUuid(l.itemId)!)
      .eq('workspace_id', ctx.workspaceId);
  }

  await syncMetaAndSeq(ctx.client, ctx.workspaceId, ws);
  await syncLatestAudit(ctx.client, ctx.workspaceId, ws);
  return true;
}

export async function persistSecurityToSupabase(ws: SilverdeskWorkspace, token?: string): Promise<boolean> {
  const ctx = await getReadyContext(token);
  if (!ctx) return false;
  await syncMetaAndSeq(ctx.client, ctx.workspaceId, ws);
  await syncLatestAudit(ctx.client, ctx.workspaceId, ws);
  return true;
}

export async function persistUserToSupabase(ws: SilverdeskWorkspace, u: UserAccount, token?: string): Promise<boolean> {
  const ctx = await getReadyContext(token);
  if (!ctx) return false;
  const { error } = await ctx.client.from('workspace_members').upsert(
    {
      id: toPgUuid(u.id)!,
      workspace_id: ctx.workspaceId,
      code: u.code,
      full_name: u.fullName,
      email: u.email,
      role: u.role,
      status: u.status,
      modules: u.modules,
      is_owner: u.isOwner,
      mfa_enabled: u.mfaEnabled,
      created_at: u.createdAt,
      updated_at: u.updatedAt,
    },
    { onConflict: 'id' }
  );
  if (error) throw new Error(`Failed to save user in Supabase: ${error.message}`);
  await syncMetaAndSeq(ctx.client, ctx.workspaceId, ws);
  await syncLatestAudit(ctx.client, ctx.workspaceId, ws);
  return true;
}

export async function persistPreferencesToSupabase(
  ws: SilverdeskWorkspace,
  userId: string,
  prefs: UserPreferences,
  token?: string
): Promise<boolean> {
  const ctx = await getReadyContext(token);
  if (!ctx) return false;
  const memberId = await resolveActorMemberId(ctx.client, ctx.workspaceId, userId);
  if (!memberId) return false;
  const { error } = await ctx.client.from('user_preferences').upsert(
    {
      workspace_id: ctx.workspaceId,
      member_id: memberId,
      pinned_shortcut_ids: prefs.pinnedShortcutIds,
      shortcut_keys: prefs.shortcutKeys,
      updated_at: prefs.updatedAt || new Date().toISOString(),
    },
    { onConflict: 'workspace_id,member_id' }
  );
  if (error) throw new Error(`Failed to save preferences in Supabase: ${error.message}`);
  await syncMetaAndSeq(ctx.client, ctx.workspaceId, ws);
  return true;
}

export async function persistDeviceToSupabase(ws: SilverdeskWorkspace, d: ApprovedDevice, token?: string): Promise<boolean> {
  const ctx = await getReadyContext(token);
  if (!ctx) return false;
  const memberId = await resolveActorMemberId(ctx.client, ctx.workspaceId, d.userId);
  if (!memberId) return false;
  const id = toPgUuid(d.id)!;
  const { error } = await ctx.client.from('approved_devices').upsert(
    {
      id,
      workspace_id: ctx.workspaceId,
      member_id: memberId,
      label: d.label,
      token_hash: crypto.createHash('sha256').update(d.id).digest('hex'),
      last_active_at: d.lastActiveAt,
      revoked_at: d.revokedAt,
    },
    { onConflict: 'id' }
  );
  if (error) throw new Error(`Failed to save approved device in Supabase: ${error.message}`);
  await syncMetaAndSeq(ctx.client, ctx.workspaceId, ws);
  await syncLatestAudit(ctx.client, ctx.workspaceId, ws);
  return true;
}

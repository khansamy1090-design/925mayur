import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { SupabaseConnectionStatus } from '../shared/types.ts';
import { runtimeConfig } from './runtimeConfig.ts';

export function getSupabaseConfig() {
  // 1. Persisted UI-connected Supabase credentials take precedence & survive restarts
  const saved = runtimeConfig.getSavedSupabaseConnection();
  if (saved && saved.url && saved.publishableKey) {
    return {
      url: saved.url,
      publishableKey: saved.publishableKey,
      serviceKey: saved.serviceKey || '',
      configured: true,
      safeHost: saved.safeHost,
      source: 'saved' as const,
      connectedAt: saved.connectedAt,
      lastCheckedAt: saved.lastCheckedAt,
      lastError: saved.lastError,
    };
  }

  // 2. If user explicitly clicked Disconnect, stay disconnected even if env vars exist
  if (runtimeConfig.isDisconnectedByUser()) {
    return {
      url: '',
      publishableKey: '',
      serviceKey: '',
      configured: false,
      safeHost: null,
      source: 'none' as const,
      connectedAt: null,
      lastCheckedAt: null,
      lastError: null,
    };
  }

  // 3. Fallback to server environment variables
  const url = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const publishableKey = (process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || '').trim();
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

  const configured = Boolean(url && publishableKey && /^https?:\/\//i.test(url));
  let safeHost: string | null = null;
  if (configured) {
    try {
      safeHost = new URL(url).host;
    } catch {
      safeHost = null;
    }
  }
  return {
    url,
    publishableKey,
    serviceKey,
    configured,
    safeHost,
    source: configured ? ('env' as const) : ('none' as const),
    connectedAt: null,
    lastCheckedAt: null,
    lastError: null,
  };
}

/** Return safe, zero-secret connection metadata for the Settings -> Supabase UI. */
export function getSupabaseStatusSummary(probe?: {
  dbSyncReady: boolean;
  dbSyncState: SupabaseConnectionStatus['dbSyncState'];
  dbSyncMessage: string;
  workspaceId: string | null;
}): SupabaseConnectionStatus {
  const cfg = getSupabaseConfig();
  const defaultState: SupabaseConnectionStatus['dbSyncState'] = !cfg.configured
    ? 'not_connected'
    : cfg.serviceKey
      ? 'connection_error'
      : 'needs_service_key';
  const defaultMessage = !cfg.configured
    ? 'Not connected to Supabase yet. Records are in local server memory until you connect.'
    : cfg.serviceKey
      ? 'Checking Supabase database tables…'
      : 'Add your Service Role Key (server-only) or sign in with your Supabase Owner account so all dashboard records save directly to PostgreSQL.';
  return {
    connected: cfg.configured,
    source: cfg.source,
    projectUrl: cfg.configured ? cfg.url : null,
    projectHost: cfg.safeHost,
    publishableKeyConfigured: Boolean(cfg.publishableKey),
    serviceRoleKeyConfigured: Boolean(cfg.serviceKey),
    connectedAt: cfg.connectedAt,
    lastCheckedAt: cfg.lastCheckedAt,
    lastError: cfg.lastError,
    persistent: true,
    dbSyncReady: probe ? probe.dbSyncReady : false,
    dbSyncState: probe ? probe.dbSyncState : defaultState,
    dbSyncMessage: probe ? probe.dbSyncMessage : defaultMessage,
    workspaceId: probe ? probe.workspaceId : null,
  };
}

export function isLocalPreviewAllowed(): boolean {
  if (process.env.ALLOW_LOCAL_PREVIEW === 'true') return true;
  const { configured } = getSupabaseConfig();
  if (configured) return false;
  return process.env.NODE_ENV !== 'production';
}

export function createSupabaseAuthClient(accessToken?: string): SupabaseClient | null {
  const { url, publishableKey, configured } = getSupabaseConfig();
  if (!configured) return null;
  return createClient(url, publishableKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    global: accessToken
      ? { headers: { Authorization: `Bearer ${accessToken}` } }
      : undefined,
  });
}

export function createSupabaseAdminClient(): SupabaseClient | null {
  const { url, serviceKey, configured } = getSupabaseConfig();
  if (!configured || !serviceKey) return null;
  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

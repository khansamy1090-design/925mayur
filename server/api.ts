import express, { type Request, type Response, type NextFunction } from 'express';
import cookieParser from 'cookie-parser';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { SilverdeskWorkspace, StoreError } from './store.ts';
import {
  createSupabaseAuthClient,
  getSupabaseConfig,
  getSupabaseStatusSummary,
  isLocalPreviewAllowed,
} from './supabase.ts';
import {
  runtimeConfig,
  validateSupabaseProjectUrl,
  verifySupabaseConnectivity,
} from './runtimeConfig.ts';
import {
  clearSupabaseRepoCache,
  hydrateWorkspaceFromSupabase,
  persistCustomerToSupabase,
  persistDeviceToSupabase,
  persistItemToSupabase,
  persistLogoToSupabase,
  persistPacketToSupabase,
  persistPreferencesToSupabase,
  persistProfileToSupabase,
  persistSecurityToSupabase,
  persistStaffToSupabase,
  persistTransactionToSupabase,
  persistUserToSupabase,
  probeSupabaseDatabase,
} from './supabaseRepo.ts';
import {
  loadWhatsAppConfigFromEnv,
  verifyBearerToken,
  WhatsAppService,
  WhatsAppServiceError,
} from './whatsapp.ts';
import {
  computeInvoiceVersionHash,
  generateInvoicePdfBuffer,
  verifySignedInvoicePdfToken,
} from './whatsappPdf.ts';
import { sanitizeFilename } from '../shared/exact.ts';
import { buildEnvTemplate, STORAGE_BUCKET_SQL } from '../shared/supabaseSetup.ts';
import type {
  ModuleKey,
  SessionInfo,
  SupabaseSqlScript,
  SupabaseSqlScriptsPayload,
  UserAccount,
} from '../shared/types.ts';

// Process-scoped isolated preview workspace (empty book at startup!)
const previewWorkspace = new SilverdeskWorkspace('local_preview');
const LOGO_STORE_PATH = path.resolve(process.cwd(), '.data', 'silverdesk-logo.json');

function loadPersistedLogo() {
  try {
    if (!fs.existsSync(LOGO_STORE_PATH)) return;
    const raw = JSON.parse(fs.readFileSync(LOGO_STORE_PATH, 'utf8')) as {
      dataUrl?: string | null;
      mime?: string | null;
      version?: number;
      updatedAt?: string | null;
    };
    if (raw && typeof raw.dataUrl === 'string' && raw.dataUrl.startsWith('data:image/')) {
      previewWorkspace.profile.logoDataUrl = raw.dataUrl;
      previewWorkspace.profile.logoMime = raw.mime ?? null;
      previewWorkspace.profile.logoVersion = Number(raw.version || 1);
      previewWorkspace.profile.logoUpdatedAt = raw.updatedAt ?? null;
    }
  } catch {
    // Ignore corrupted logo file cleanly
  }
}

function savePersistedLogo(dataUrl: string | null, mime: string | null, version: number, updatedAt: string | null) {
  try {
    const dir = path.dirname(LOGO_STORE_PATH);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${LOGO_STORE_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ dataUrl, mime, version, updatedAt }), { mode: 0o600 });
    fs.renameSync(tmp, LOGO_STORE_PATH);
  } catch {
    // Ignore disk persistence errors in read-only environments
  }
}

loadPersistedLogo();

const defaultWhatsAppService = new WhatsAppService({ config: loadWhatsAppConfigFromEnv });
defaultWhatsAppService.registerWorkspace(previewWorkspace.workspaceId, previewWorkspace);

// Ephemeral in-memory session registry for explicit Local Preview mode only
interface PreviewSession {
  token: string;
  userId: string;
  deviceId: string;
  createdAt: number;
}
const previewSessions = new Map<string, PreviewSession>();

// Simple auth rate limiter (per IP)
const authAttempts = new Map<string, { count: number; resetAt: number }>();
function checkRateLimit(ip: string): boolean {
  const now = Date.now();
  const entry = authAttempts.get(ip);
  if (!entry || now > entry.resetAt) {
    authAttempts.set(ip, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (entry.count >= 20) return false;
  entry.count += 1;
  return true;
}

const COOKIE_NAME = 'sd_session';
const DEVICE_COOKIE = 'sd_device';

function getCookieOptions(req: Request) {
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const isHttps = req.secure || forwardedProto === 'https';
  return {
    httpOnly: true,
    secure: isHttps,
    sameSite: isHttps ? ('none' as const) : ('lax' as const),
    partitioned: isHttps,
    path: '/',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  };
}

function verifyOrigin(req: Request, res: Response, next: NextFunction) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    return next();
  }
  const origin = req.headers.origin;
  if (!origin) return next(); // Same-origin fetch or non-browser test
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  try {
    const originHost = new URL(origin).host;
    if (host && originHost === host) return next();
  } catch {
    // invalid origin
  }
  // Allow explicit custom header X-Requested-With on cookie-authenticated mutations
  if (req.headers['x-requested-with'] === 'Silverdesk') return next();
  return res.status(403).json({ error: 'Cross-origin request blocked.' });
}

interface AuthedRequest extends Request {
  sdUser?: UserAccount;
  sdMode?: 'local_preview' | 'supabase';
  sdDeviceId?: string;
  sdAccessToken?: string;
}

function extractToken(req: Request): string | null {
  const auth = req.headers.authorization;
  if (auth && auth.startsWith('Bearer ')) return auth.slice(7).trim();
  if (req.cookies?.[COOKIE_NAME]) return String(req.cookies[COOKIE_NAME]);
  return null;
}

async function resolveSession(req: Request): Promise<{ user: UserAccount; mode: 'local_preview' | 'supabase'; deviceId?: string; rawToken?: string } | null> {
  const token = extractToken(req);
  if (!token) return null;

  // 1. Check persistent local/trial owner session first (survives restarts and Supabase connects!)
  const persistedTrial = runtimeConfig.findSession(token) ?? previewSessions.get(token);
  if (persistedTrial) {
    // Match exact ID or fall back to workspace owner if workspace_members replaced the default ID
    const user =
      previewWorkspace.users.find((u) => u.id === persistedTrial.userId && u.status === 'Active') ??
      (persistedTrial.userId === 'user_owner_101' ? previewWorkspace.getOwner() : undefined);
    if (user && user.status === 'Active') {
      if (previewWorkspace.security.approvedDeviceMode) {
        const dev = previewWorkspace.devices.find((d) => d.id === persistedTrial.deviceId);
        if (dev && dev.revokedAt) return null;
      }
      return { mode: 'local_preview', user, deviceId: persistedTrial.deviceId, rawToken: token };
    }
  }

  // 2. Otherwise verify real Supabase Auth session if Supabase is connected
  const sbCfg = getSupabaseConfig();
  if (sbCfg.configured) {
    const client = createSupabaseAuthClient(token);
    if (!client) return null;
    const { data, error } = await client.auth.getUser(token);
    if (error || !data?.user) return null;
    // In live Supabase mode, verify active workspace_members row via RLS
    const { data: member } = await client
      .from('workspace_members')
      .select('id, code, full_name, email, role, status, modules, is_owner, mfa_enabled')
      .eq('user_id', data.user.id)
      .eq('status', 'Active')
      .maybeSingle();
    if (!member) return null;
    return {
      mode: 'supabase',
      rawToken: token,
      user: {
        id: member.id,
        code: member.code,
        fullName: member.full_name,
        email: member.email,
        role: member.role,
        status: member.status,
        modules: member.modules,
        isOwner: member.is_owner,
        mfaEnabled: member.mfa_enabled,
        provisioned: true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    };
  }

  return null;
}

function requireAuth(moduleRequired?: ModuleKey) {
  return async (req: AuthedRequest, res: Response, next: NextFunction) => {
    try {
      const resolved = await resolveSession(req);
      if (!resolved) {
        return res.status(401).json({ error: 'Authentication required.' });
      }
      if (moduleRequired && !resolved.user.isOwner && !resolved.user.modules.includes(moduleRequired)) {
        return res.status(403).json({ error: `You do not have access to ${moduleRequired}.` });
      }
      req.sdUser = resolved.user;
      req.sdMode = resolved.mode;
      req.sdDeviceId = resolved.deviceId;
      req.sdAccessToken = resolved.mode === 'supabase' ? resolved.rawToken : undefined;
      next();
    } catch {
      res.status(401).json({ error: 'Session verification failed.' });
    }
  };
}

function handleError(res: Response, err: unknown) {
  if (err instanceof StoreError) {
    return res.status(err.status).json({ error: err.message, fieldErrors: err.fieldErrors });
  }
  const msg = err instanceof Error ? err.message : 'Unexpected server error.';
  return res.status(500).json({ error: msg });
}

/** Validate PNG/JPEG/WebP magic bytes and max 1.5 MB; normalize real MIME from binary header */
export function validateLogoDataUrl(
  dataUrl: string
): { ok: boolean; mime?: string; normalizedDataUrl?: string; error?: string } {
  const match = /^data:(image\/(?:png|x-png|jpeg|jpg|pjpeg|webp));base64,([\s\S]+)$/i.exec(dataUrl.trim());
  if (!match) return { ok: false, error: 'Only PNG, JPEG, or WebP images are allowed.' };
  const cleanB64 = match[2].replace(/\s+/g, '');
  if (!cleanB64 || !/^[A-Za-z0-9+/=]+$/.test(cleanB64)) {
    return { ok: false, error: 'Invalid image data. Please choose another file.' };
  }
  const buf = Buffer.from(cleanB64, 'base64');
  if (buf.length === 0) return { ok: false, error: 'Image file is empty.' };
  if (buf.length > 1.5 * 1024 * 1024) {
    return { ok: false, error: 'Logo file must be 1.5 MB or smaller. Try a smaller image.' };
  }
  // Detect actual image format from magic bytes (never trust file extension or declared MIME alone)
  const isPng = buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const isJpeg = buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const isWebp = buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP';
  let detectedMime: 'image/png' | 'image/jpeg' | 'image/webp' | null = null;
  if (isPng) detectedMime = 'image/png';
  else if (isJpeg) detectedMime = 'image/jpeg';
  else if (isWebp) detectedMime = 'image/webp';
  if (!detectedMime) {
    return { ok: false, error: 'Only genuine PNG, JPEG, or WebP image files are supported.' };
  }
  return {
    ok: true,
    mime: detectedMime,
    normalizedDataUrl: `data:${detectedMime};base64,${cleanB64}`,
  };
}

export interface CreateApiRouterOptions {
  whatsappService?: WhatsAppService;
  workspace?: SilverdeskWorkspace;
}

export function createApiRouter(options: CreateApiRouterOptions = {}) {
  const activeWorkspace = options.workspace ?? previewWorkspace;
  const waService = options.whatsappService ?? defaultWhatsAppService;
  if (options.workspace && !waService.getWorkspace(options.workspace.workspaceId)) {
    waService.registerWorkspace(options.workspace.workspaceId, options.workspace);
  }
  const router = express.Router();
  router.use(cookieParser());
  router.use(express.json({ limit: '6mb' })); // Accommodates base64-encoded logo uploads cleanly
  router.use((err: any, _req: Request, res: Response, next: NextFunction) => {
    if (err?.type === 'entity.too.large') {
      return res.status(413).json({ error: 'Uploaded file is too large. Please choose a smaller logo image.' });
    }
    if (err instanceof SyntaxError && 'body' in err) {
      return res.status(400).json({ error: 'Invalid request payload.' });
    }
    next(err);
  });
  router.use(verifyOrigin);

  // Prevent caching of private financial data
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  // ===== Session & Auth =====
  router.get('/session', async (req: Request, res: Response) => {
    const sbCfg = getSupabaseConfig();
    const trialInfo = runtimeConfig.getTrialAuthInfo();
    const resolved = await resolveSession(req);
    const info: SessionInfo = {
      configured: true,
      localPreviewAvailable: isLocalPreviewAllowed(),
      trialLoginAvailable: true,
      trialLoginId: trialInfo.usingDefaultPassword ? trialInfo.loginId : undefined,
      usingDefaultPassword: trialInfo.usingDefaultPassword,
      supabaseConnected: sbCfg.configured,
      supabaseHost: sbCfg.safeHost,
      supabaseSource: sbCfg.source,
      authenticated: Boolean(resolved),
      mode: resolved ? resolved.mode : 'none',
      user: resolved ? resolved.user : null,
      ownerOnlyMode: previewWorkspace.security.ownerOnlyMode,
      message: sbCfg.configured
        ? undefined
        : 'Sign in with your trial ID and password, then connect Supabase inside Settings.',
    };
    res.json(info);
  });

  router.post('/auth/login', async (req: Request, res: Response) => {
    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown');
    if (!checkRateLimit(ip)) {
      return res.status(429).json({ error: 'Too many sign-in attempts. Please wait a minute and try again.' });
    }
    const identifier = String(req.body?.email || req.body?.loginId || '').trim();
    const password = String(req.body?.password || '');
    if (!identifier || !password) {
      return res.status(400).json({ error: 'Enter your ID / email and password.' });
    }

    // 1. Trial / Owner login verified against persistent scrypt-hashed password on server
    if (runtimeConfig.isTrialLoginIdentifier(identifier)) {
      if (!runtimeConfig.verifyTrialCredentials(identifier, password)) {
        return res.status(401).json({ error: 'Invalid ID or password.' });
      }
      const owner = activeWorkspace.getOwner();
      const token = crypto.randomBytes(32).toString('hex');
      const deviceId = req.cookies?.[DEVICE_COOKIE] || `dev_${crypto.randomUUID()}`;
      runtimeConfig.saveSession(token, owner.id, deviceId);
      previewSessions.set(token, { token, userId: owner.id, deviceId, createdAt: Date.now() });
      res.cookie(COOKIE_NAME, token, getCookieOptions(req));
      res.cookie(DEVICE_COOKIE, deviceId, getCookieOptions(req));
      return res.json({ ok: true, mode: 'local_preview', user: owner, sessionToken: token });
    }

    // 2. Otherwise authenticate against connected Supabase Auth
    const sbCfg = getSupabaseConfig();
    if (!sbCfg.configured) {
      return res.status(401).json({ error: 'Invalid ID or password.' });
    }
    const client = createSupabaseAuthClient();
    if (!client) return res.status(503).json({ error: 'Supabase client unavailable.' });
    const { data, error } = await client.auth.signInWithPassword({ email: identifier.toLowerCase(), password });
    if (error || !data.session) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }
    res.cookie(COOKIE_NAME, data.session.access_token, getCookieOptions(req));
    return res.json({ ok: true, mode: 'supabase', sessionToken: data.session.access_token });
  });

  // Kept for isolated automated tests & dev tooling
  router.post('/auth/local-preview', async (req: Request, res: Response) => {
    if (!isLocalPreviewAllowed()) {
      return res.status(403).json({ error: 'Local preview is disabled in production.' });
    }
    const owner = previewWorkspace.getOwner();
    const token = crypto.randomBytes(32).toString('hex');
    const deviceId = req.cookies?.[DEVICE_COOKIE] || `dev_${crypto.randomUUID()}`;
    previewSessions.set(token, { token, userId: owner.id, deviceId, createdAt: Date.now() });
    res.cookie(COOKIE_NAME, token, getCookieOptions(req));
    res.cookie(DEVICE_COOKIE, deviceId, getCookieOptions(req));
    return res.json({ ok: true, mode: 'local_preview', user: owner, sessionToken: token });
  });

  router.post('/auth/logout', async (req: Request, res: Response) => {
    const token = extractToken(req);
    if (token) {
      previewSessions.delete(token);
      runtimeConfig.deleteSession(token);
    }
    res.clearCookie(COOKIE_NAME, { path: '/' });
    res.json({ ok: true });
  });

  // ===== Workspace Snapshot & Sync =====
  router.get('/workspace', requireAuth(), async (req: AuthedRequest, res: Response) => {
    try {
      const sbCfg = getSupabaseConfig();
      const useSupabase = sbCfg.configured && activeWorkspace === previewWorkspace;
      const probe = useSupabase
        ? await hydrateWorkspaceFromSupabase(activeWorkspace, req.sdAccessToken)
        : {
            dbSyncReady: false,
            dbSyncState: 'not_connected' as const,
            dbSyncMessage: 'Not connected to Supabase yet. Records are in local server memory only.',
            workspaceId: null,
          };

      const resolvedUser =
        activeWorkspace.users.find((u) => u.id === req.sdUser!.id) ??
        (req.sdUser!.isOwner ? activeWorkspace.getOwner() : req.sdUser!);

      const snap = activeWorkspace.getSnapshot(resolvedUser, req.sdDeviceId);
      res.json({
        ...snap,
        mode: probe.dbSyncReady ? 'supabase' : snap.mode,
        projectHost: sbCfg.safeHost ?? snap.projectHost,
        dbSyncReady: probe.dbSyncReady,
        dbSyncState: probe.dbSyncState,
        dbSyncMessage: probe.dbSyncMessage,
        whatsappStatuses: waService.getInvoiceStatusMap(activeWorkspace.workspaceId),
      });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.get('/sync/status', requireAuth(), async (req: AuthedRequest, res: Response) => {
    const sbCfg = getSupabaseConfig();
    const probe =
      sbCfg.configured && activeWorkspace === previewWorkspace
        ? await probeSupabaseDatabase(req.sdAccessToken)
        : null;
    res.json({
      revision: activeWorkspace.revision,
      lastSyncAt: activeWorkspace.lastSyncAt,
      mode: probe?.dbSyncReady ? 'supabase' : 'local_preview',
      projectHost: sbCfg.safeHost,
      supabaseConnected: sbCfg.configured,
      dbSyncReady: probe?.dbSyncReady ?? false,
      dbSyncState: probe?.dbSyncState ?? 'not_connected',
      dbSyncMessage: probe?.dbSyncMessage ?? 'Not connected to Supabase yet.',
    });
  });

  // ===== Preferences & Shortcuts =====
  router.put('/preferences', requireAuth(), async (req: AuthedRequest, res: Response) => {
    try {
      const saved = await activeWorkspace.savePreferences(req.sdUser!, req.body || {});
      if (activeWorkspace === previewWorkspace) {
        await persistPreferencesToSupabase(activeWorkspace, req.sdUser!.id, saved, req.sdAccessToken);
      }
      res.json({ preferences: saved, revision: activeWorkspace.revision });
    } catch (err) {
      handleError(res, err);
    }
  });

  // ===== Masters =====
  router.post('/customers', requireAuth('Masters'), async (req: AuthedRequest, res: Response) => {
    try {
      const customer = await activeWorkspace.saveCustomer(req.sdUser!, req.body || {});
      if (activeWorkspace === previewWorkspace) {
        await persistCustomerToSupabase(activeWorkspace, customer, req.sdAccessToken);
      }
      res.json({ customer, revision: activeWorkspace.revision });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.put('/customers/:id', requireAuth('Masters'), async (req: AuthedRequest, res: Response) => {
    try {
      const customer = await activeWorkspace.saveCustomer(req.sdUser!, { ...(req.body || {}), id: req.params.id });
      if (activeWorkspace === previewWorkspace) {
        await persistCustomerToSupabase(activeWorkspace, customer, req.sdAccessToken);
      }
      res.json({ customer, revision: activeWorkspace.revision });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/staff', requireAuth('Masters'), async (req: AuthedRequest, res: Response) => {
    try {
      const staff = await activeWorkspace.saveStaff(req.sdUser!, req.body || {});
      if (activeWorkspace === previewWorkspace) {
        await persistStaffToSupabase(activeWorkspace, staff, req.sdAccessToken);
      }
      res.json({ staff, revision: activeWorkspace.revision });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.put('/staff/:id', requireAuth('Masters'), async (req: AuthedRequest, res: Response) => {
    try {
      const staff = await activeWorkspace.saveStaff(req.sdUser!, { ...(req.body || {}), id: req.params.id });
      if (activeWorkspace === previewWorkspace) {
        await persistStaffToSupabase(activeWorkspace, staff, req.sdAccessToken);
      }
      res.json({ staff, revision: activeWorkspace.revision });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/items', requireAuth('Masters'), async (req: AuthedRequest, res: Response) => {
    try {
      const item = await activeWorkspace.saveItem(req.sdUser!, req.body || {});
      if (activeWorkspace === previewWorkspace) {
        await persistItemToSupabase(activeWorkspace, item, req.sdAccessToken);
      }
      res.json({ item, revision: activeWorkspace.revision });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.put('/items/:id', requireAuth('Masters'), async (req: AuthedRequest, res: Response) => {
    try {
      const item = await activeWorkspace.saveItem(req.sdUser!, { ...(req.body || {}), id: req.params.id });
      if (activeWorkspace === previewWorkspace) {
        await persistItemToSupabase(activeWorkspace, item, req.sdAccessToken);
      }
      res.json({ item, revision: activeWorkspace.revision });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/packets', requireAuth('Masters'), async (req: AuthedRequest, res: Response) => {
    try {
      const packet = await activeWorkspace.savePacket(req.sdUser!, req.body || {});
      if (activeWorkspace === previewWorkspace) {
        await persistPacketToSupabase(activeWorkspace, packet, req.sdAccessToken);
      }
      res.json({ packet, revision: activeWorkspace.revision });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.put('/packets/:id', requireAuth('Masters'), async (req: AuthedRequest, res: Response) => {
    try {
      const packet = await activeWorkspace.savePacket(req.sdUser!, { ...(req.body || {}), id: req.params.id });
      if (activeWorkspace === previewWorkspace) {
        await persistPacketToSupabase(activeWorkspace, packet, req.sdAccessToken);
      }
      res.json({ packet, revision: activeWorkspace.revision });
    } catch (err) {
      handleError(res, err);
    }
  });

  // ===== Atomic Transactions =====
  router.post('/transactions/invoice', requireAuth(), async (req: AuthedRequest, res: Response) => {
    try {
      const dir = req.body?.direction === 'inward' ? 'inward' : 'outward';
      const mod: ModuleKey = dir === 'inward' ? 'Inwards' : 'Outwards';
      if (!req.sdUser!.isOwner && !req.sdUser!.modules.includes(mod)) {
        return res.status(403).json({ error: `Access denied for ${mod}.` });
      }
      const tx = await activeWorkspace.postInvoice(req.sdUser!, req.body);
      if (activeWorkspace === previewWorkspace) {
        await persistTransactionToSupabase(activeWorkspace, tx, req.sdAccessToken);
      }
      // Enqueue durable WhatsApp send job ONLY after a committed finalized sales invoice.
      // Never triggered on draft saves, edits, page loads, or rejected writes.
      if (tx.type === 'jewellery_sale' && !tx.isReversal) {
        try {
          const waCfg = waService.getConfigSnapshot();
          const waSettings = waService.getSettings(activeWorkspace.workspaceId);
          const { created } = await waService.enqueueInvoiceFinalizationJob({
            tenantId: activeWorkspace.workspaceId,
            invoiceId: tx.id,
            environment: waSettings.mode,
          });
          if (created && waCfg.sendEnabled && waSettings.automationEnabled && waSettings.autoInvoiceSending) {
            await waService.dispatchInvoiceJob({
              tenantId: activeWorkspace.workspaceId,
              invoiceId: tx.id,
              environment: waSettings.mode,
            });
          }
        } catch {
          // Never fail or roll back a committed accounting invoice due to WhatsApp hook issues
        }
      }
      res.json({ transaction: tx, revision: activeWorkspace.revision });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/transactions/advance', requireAuth(), async (req: AuthedRequest, res: Response) => {
    try {
      const dir = req.body?.direction === 'inward' ? 'inward' : 'outward';
      const mod: ModuleKey = dir === 'inward' ? 'Inwards' : 'Outwards';
      if (!req.sdUser!.isOwner && !req.sdUser!.modules.includes(mod)) {
        return res.status(403).json({ error: `Access denied for ${mod}.` });
      }
      const tx = await activeWorkspace.postAdvance(req.sdUser!, req.body);
      if (activeWorkspace === previewWorkspace) {
        await persistTransactionToSupabase(activeWorkspace, tx, req.sdAccessToken);
      }
      res.json({ transaction: tx, revision: activeWorkspace.revision });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/transactions/settlement', requireAuth(), async (req: AuthedRequest, res: Response) => {
    try {
      const dir = req.body?.direction === 'inward' ? 'inward' : 'outward';
      const mod: ModuleKey = dir === 'inward' ? 'Inwards' : 'Outwards';
      if (!req.sdUser!.isOwner && !req.sdUser!.modules.includes(mod)) {
        return res.status(403).json({ error: `Access denied for ${mod}.` });
      }
      const tx = await activeWorkspace.postSettlementPayment(req.sdUser!, req.body);
      if (activeWorkspace === previewWorkspace) {
        await persistTransactionToSupabase(activeWorkspace, tx, req.sdAccessToken);
      }
      res.json({ transaction: tx, revision: activeWorkspace.revision });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/transactions/direct-payment', requireAuth('Payments'), async (req: AuthedRequest, res: Response) => {
    try {
      const tx = await activeWorkspace.postDirectPayment(req.sdUser!, req.body);
      if (activeWorkspace === previewWorkspace) {
        await persistTransactionToSupabase(activeWorkspace, tx, req.sdAccessToken);
      }
      res.json({ transaction: tx, revision: activeWorkspace.revision });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/transactions/expense', requireAuth('Payments'), async (req: AuthedRequest, res: Response) => {
    try {
      const tx = await activeWorkspace.postExpense(req.sdUser!, req.body);
      if (activeWorkspace === previewWorkspace) {
        await persistTransactionToSupabase(activeWorkspace, tx, req.sdAccessToken);
      }
      res.json({ transaction: tx, revision: activeWorkspace.revision });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/transactions/:id/reverse', requireAuth(), async (req: AuthedRequest, res: Response) => {
    try {
      const tx = await activeWorkspace.reverseTransaction(req.sdUser!, req.params.id, req.body?.reason || '');
      if (activeWorkspace === previewWorkspace) {
        await persistTransactionToSupabase(activeWorkspace, tx, req.sdAccessToken);
      }
      res.json({ transaction: tx, revision: activeWorkspace.revision });
    } catch (err) {
      handleError(res, err);
    }
  });

  // ===== Settings, Profile, Logo, Users, Devices =====
  router.put('/settings/profile', requireAuth('Settings'), async (req: AuthedRequest, res: Response) => {
    try {
      const profile = await activeWorkspace.saveProfile(req.sdUser!, req.body || {});
      if (activeWorkspace === previewWorkspace) {
        await persistProfileToSupabase(activeWorkspace, req.sdAccessToken);
      }
      res.json({ profile, revision: activeWorkspace.revision });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/settings/logo', requireAuth('Settings'), async (req: AuthedRequest, res: Response) => {
    try {
      const dataUrl = req.body?.dataUrl;
      if (dataUrl === null) {
        const profile = await activeWorkspace.setLogo(req.sdUser!, null, null);
        if (activeWorkspace === previewWorkspace) {
          const syncedToSb = await persistLogoToSupabase(activeWorkspace, null, null, req.sdAccessToken);
          if (!syncedToSb) {
            savePersistedLogo(null, null, profile.logoVersion, profile.logoUpdatedAt);
          }
        }
        return res.json({ profile, revision: activeWorkspace.revision });
      }
      if (typeof dataUrl !== 'string') return res.status(400).json({ error: 'Invalid logo payload.' });
      const check = validateLogoDataUrl(dataUrl);
      if (!check.ok || !check.normalizedDataUrl) {
        return res.status(400).json({ error: check.error || 'Could not validate logo image.' });
      }
      const profile = await activeWorkspace.setLogo(req.sdUser!, check.normalizedDataUrl, check.mime || null);
      if (activeWorkspace === previewWorkspace) {
        const syncedToSb = await persistLogoToSupabase(
          activeWorkspace,
          check.normalizedDataUrl,
          check.mime || null,
          req.sdAccessToken
        );
        if (!syncedToSb) {
          savePersistedLogo(profile.logoDataUrl, profile.logoMime, profile.logoVersion, profile.logoUpdatedAt);
        }
      }
      res.json({ profile, revision: activeWorkspace.revision });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/settings/users', requireAuth('Settings'), async (req: AuthedRequest, res: Response) => {
    try {
      const user = await activeWorkspace.saveUser(req.sdUser!, req.body || {});
      if (activeWorkspace === previewWorkspace) {
        await persistUserToSupabase(activeWorkspace, user, req.sdAccessToken);
      }
      res.json({ user, revision: activeWorkspace.revision });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.put('/settings/users/:id', requireAuth('Settings'), async (req: AuthedRequest, res: Response) => {
    try {
      const user = await activeWorkspace.saveUser(req.sdUser!, { ...(req.body || {}), id: req.params.id });
      if (activeWorkspace === previewWorkspace) {
        await persistUserToSupabase(activeWorkspace, user, req.sdAccessToken);
      }
      res.json({ user, revision: activeWorkspace.revision });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.put('/settings/security', requireAuth('Settings'), async (req: AuthedRequest, res: Response) => {
    try {
      const security = await activeWorkspace.updateSecurity(req.sdUser!, req.body || {});
      if (activeWorkspace === previewWorkspace) {
        await persistSecurityToSupabase(activeWorkspace, req.sdAccessToken);
      }
      res.json({ security, revision: activeWorkspace.revision });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/settings/devices/approve', requireAuth('Settings'), async (req: AuthedRequest, res: Response) => {
    try {
      const device = await activeWorkspace.approveDevice(req.sdUser!, req.body?.label || 'Authorized device');
      if (activeWorkspace === previewWorkspace) {
        await persistDeviceToSupabase(activeWorkspace, device, req.sdAccessToken);
      }
      res.json({ device, revision: activeWorkspace.revision });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/settings/devices/:id/revoke', requireAuth('Settings'), async (req: AuthedRequest, res: Response) => {
    try {
      const device = await activeWorkspace.revokeDevice(req.sdUser!, req.params.id);
      if (activeWorkspace === previewWorkspace) {
        await persistDeviceToSupabase(activeWorkspace, device, req.sdAccessToken);
      }
      res.json({ device, revision: activeWorkspace.revision });
    } catch (err) {
      handleError(res, err);
    }
  });

  // ===== Password Change (Persistent Server-Side) =====
  router.post('/settings/password', requireAuth(), async (req: AuthedRequest, res: Response) => {
    try {
      const currentPassword = String(req.body?.currentPassword || '');
      const newPassword = String(req.body?.newPassword || '');
      const confirmPassword = String(req.body?.confirmPassword || '');

      if (!currentPassword || !newPassword) {
        return res.status(400).json({ error: 'Enter both your current password and a new password.' });
      }
      if (newPassword.length < 8) {
        return res.status(400).json({ error: 'New password must be at least 8 characters long.' });
      }
      if (confirmPassword && newPassword !== confirmPassword) {
        return res.status(400).json({ error: 'New password and confirmation do not match.' });
      }
      if (newPassword === currentPassword) {
        return res.status(400).json({ error: 'Choose a new password different from your current password.' });
      }

      if (req.sdMode === 'supabase') {
        const token = extractToken(req);
        if (!token) return res.status(401).json({ error: 'Authentication required.' });
        const client = createSupabaseAuthClient(token);
        if (!client) return res.status(503).json({ error: 'Supabase is not connected.' });
        // Re-verify current password before updating
        const verifyClient = createSupabaseAuthClient();
        if (!verifyClient) return res.status(503).json({ error: 'Supabase is not connected.' });
        const reauth = await verifyClient.auth.signInWithPassword({
          email: req.sdUser!.email,
          password: currentPassword,
        });
        if (reauth.error || !reauth.data.session) {
          return res.status(401).json({ error: 'Current password is incorrect.' });
        }
        const { error } = await client.auth.updateUser({ password: newPassword });
        if (error) {
          return res.status(400).json({ error: error.message || 'Could not update password.' });
        }
        return res.json({ ok: true, usingDefaultPassword: false });
      }

      if (!runtimeConfig.verifyTrialPassword(currentPassword)) {
        return res.status(401).json({ error: 'Current password is incorrect.' });
      }
      const updated = runtimeConfig.updateTrialPassword(newPassword);
      return res.json({ ok: true, usingDefaultPassword: updated.usingDefaultPassword, updatedAt: updated.updatedAt });
    } catch (err) {
      handleError(res, err);
    }
  });

  // ===== Persistent Supabase Connection Management (Server-Only Storage, Zero Secrets Returned) =====
  router.get('/settings/supabase', requireAuth('Settings'), async (req: AuthedRequest, res: Response) => {
    const probe = await probeSupabaseDatabase(req.sdAccessToken);
    res.json(getSupabaseStatusSummary(probe));
  });

  router.post('/settings/supabase/connect', requireAuth('Settings'), async (req: AuthedRequest, res: Response) => {
    try {
      if (!req.sdUser!.isOwner) {
        return res.status(403).json({ error: 'Only the workspace owner can connect Supabase.' });
      }
      const urlCheck = validateSupabaseProjectUrl(String(req.body?.projectUrl || ''));
      if (!urlCheck.ok) {
        return res.status(400).json({ error: urlCheck.error });
      }
      const publishableKey = String(req.body?.publishableKey || '').trim();
      const existingSaved = runtimeConfig.getSavedSupabaseConnection();
      const incomingServiceKey = String(req.body?.serviceRoleKey || '').trim();
      // Preserve existing serviceRoleKey if user left optional field blank when updating the same project
      const serviceRoleKey =
        incomingServiceKey ||
        (existingSaved && existingSaved.url === urlCheck.cleanUrl ? existingSaved.serviceKey : '');

      if (!publishableKey || publishableKey.length < 20) {
        return res.status(400).json({ error: 'Enter your valid Supabase Publishable / Anon Key.' });
      }

      // Verify REAL connectivity against Supabase before saving!
      const ping = await verifySupabaseConnectivity(urlCheck.cleanUrl, publishableKey);
      if (!ping.ok) {
        return res.status(502).json({ error: ping.error });
      }

      runtimeConfig.saveSupabaseConnection({
        url: urlCheck.cleanUrl,
        publishableKey,
        serviceKey: serviceRoleKey,
        safeHost: urlCheck.host,
      });
      clearSupabaseRepoCache();
      activeWorkspace.projectHost = urlCheck.host;
      const probe =
        activeWorkspace === previewWorkspace
          ? await hydrateWorkspaceFromSupabase(activeWorkspace, req.sdAccessToken)
          : await probeSupabaseDatabase(req.sdAccessToken);
      res.json(getSupabaseStatusSummary(probe));
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/settings/supabase/test', requireAuth('Settings'), async (req: AuthedRequest, res: Response) => {
    try {
      const cfg = getSupabaseConfig();
      if (!cfg.configured) {
        return res.status(400).json({ error: 'Supabase is not connected yet.' });
      }
      const ping = await verifySupabaseConnectivity(cfg.url, cfg.publishableKey);
      if (cfg.source === 'saved') {
        runtimeConfig.updateSupabaseCheckResult(ping.ok ? null : ping.error);
      }
      if (!ping.ok) {
        const probe = {
          dbSyncReady: false,
          dbSyncState: 'connection_error' as const,
          dbSyncMessage: ping.error,
          workspaceId: null,
        };
        return res.status(502).json({
          ok: false,
          error: ping.error,
          status: getSupabaseStatusSummary(probe),
        });
      }
      const probe =
        activeWorkspace === previewWorkspace
          ? await hydrateWorkspaceFromSupabase(activeWorkspace, req.sdAccessToken)
          : await probeSupabaseDatabase(req.sdAccessToken);
      res.json({ ok: true, status: getSupabaseStatusSummary(probe) });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/settings/supabase/disconnect', requireAuth('Settings'), (req: AuthedRequest, res: Response) => {
    if (!req.sdUser!.isOwner) {
      return res.status(403).json({ error: 'Only the workspace owner can disconnect Supabase.' });
    }
    if (req.body?.confirm !== true) {
      return res.status(400).json({ error: 'Explicit confirmation is required to disconnect Supabase.' });
    }
    runtimeConfig.disconnectSupabase();
    clearSupabaseRepoCache();
    activeWorkspace.projectHost = null;
    activeWorkspace.mode = 'local_preview';
    res.json(getSupabaseStatusSummary());
  });

  // Read-only, strictly allowlisted SQL setup scripts (zero secrets, no user-controlled paths)
  router.get('/settings/supabase/sql-scripts', requireAuth('Settings'), (req: AuthedRequest, res: Response) => {
    try {
      const rootDir = process.cwd();
      const readSql = (relPath: string) => fs.readFileSync(path.join(rootDir, relPath), 'utf8').trim();

      const schemaSql = readSql('supabase/migrations/001_silverdesk_schema.sql');
      const rlsSql = readSql('supabase/migrations/002_silverdesk_rls.sql');
      const rpcSql = readSql('supabase/migrations/003_silverdesk_rpc.sql');
      const whatsappSql = readSql('supabase/migrations/004_silverdesk_whatsapp.sql');
      const ownerSeedSql = readSql('supabase/seed_owner_template.sql');

      const scripts: SupabaseSqlScript[] = [
        {
          id: '001_schema',
          step: 1,
          title: 'Database Tables & Schema',
          shortLabel: '1. Schema',
          filename: 'supabase/migrations/001_silverdesk_schema.sql',
          description: 'Creates all Silverdesk tables (workspaces, customers, items, packets, transactions, lines, audit log) using exact NUMERIC columns.',
          optional: false,
          sql: schemaSql,
        },
        {
          id: '002_rls',
          step: 2,
          title: 'Row-Level Security (RLS)',
          shortLabel: '2. RLS',
          filename: 'supabase/migrations/002_silverdesk_rls.sql',
          description: 'Locks down every table so only active authenticated workspace members can read or write authorized modules.',
          optional: false,
          sql: rlsSql,
        },
        {
          id: '003_rpc',
          step: 3,
          title: 'Atomic Sequences & RPC',
          shortLabel: '3. RPC',
          filename: 'supabase/migrations/003_silverdesk_rpc.sql',
          description: 'Creates atomic invoice reference sequence function (sd_next_tx_ref) for collision-free numbering.',
          optional: false,
          sql: rpcSql,
        },
        {
          id: '004_whatsapp',
          step: 4,
          title: 'WhatsApp Integration Tables',
          shortLabel: '4. WhatsApp',
          filename: 'supabase/migrations/004_silverdesk_whatsapp.sql',
          description: 'Optional: run this if you use the n8n WhatsApp workflow integration (consent, dispatch jobs, receipts, staff handoffs).',
          optional: true,
          sql: whatsappSql,
        },
        {
          id: '005_storage',
          step: 5,
          title: 'Private Logo Storage Bucket',
          shortLabel: '5. Storage',
          filename: 'silverdesk-logos (Supabase Storage)',
          description: 'Creates the private silverdesk-logos bucket (max 1.5 MB, PNG/JPEG/WebP only) for company invoice logos.',
          optional: false,
          sql: STORAGE_BUCKET_SQL,
        },
        {
          id: '006_owner_seed',
          step: 6,
          title: 'Owner Bootstrap Template',
          shortLabel: '6. Owner Seed',
          filename: 'supabase/seed_owner_template.sql',
          description: 'First create your Owner user inside Supabase Auth → Users, then fill UUID, email, and name below and run this SQL.',
          optional: false,
          sql: ownerSeedSql,
        },
      ];

      const combinedCoreSql = [
        '-- ==========================================',
        '-- Silverdesk Core Setup (Steps 1 + 2 + 3 + 5)',
        '-- Paste this whole script into Supabase SQL Editor and click Run.',
        '-- ==========================================',
        '',
        '-- [Step 1] Schema',
        schemaSql,
        '',
        '-- [Step 2] Row-Level Security (RLS)',
        rlsSql,
        '',
        '-- [Step 3] Atomic Sequences & RPC',
        rpcSql,
        '',
        '-- [Step 5] Private Logo Storage Bucket',
        STORAGE_BUCKET_SQL,
      ].join('\n');

      const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
      const proto = forwardedProto === 'https' || req.secure ? 'https' : 'http';
      const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000').split(',')[0].trim();
      const safeHost = /^[a-z0-9.-]+(?::\d{1,5})?$/i.test(host) ? host : 'localhost:3000';
      const appUrl = `${proto}://${safeHost}`;
      const sbCfg = getSupabaseConfig();

      const payload: SupabaseSqlScriptsPayload = {
        scripts,
        combinedCoreSql,
        appUrl,
        envTemplate: buildEnvTemplate(appUrl, sbCfg.configured ? sbCfg.url : null),
      };
      res.json(payload);
    } catch (err) {
      handleError(res, err);
    }
  });

  // ===== WhatsApp Integration Settings (Server-Only, Zero Secrets Exposed) =====
  router.get('/settings/whatsapp', requireAuth('Settings'), (req: AuthedRequest, res: Response) => {
    try {
      res.json(waService.getAdminDashboard(activeWorkspace.workspaceId));
    } catch (err) {
      if (err instanceof WhatsAppServiceError) {
        return res.status(err.status).json({ error: err.message, code: err.code });
      }
      handleError(res, err);
    }
  });

  router.put('/settings/whatsapp', requireAuth('Settings'), (req: AuthedRequest, res: Response) => {
    try {
      if (!req.sdUser!.isOwner) {
        return res.status(403).json({ error: 'Only the workspace owner can change WhatsApp automation or mode settings.' });
      }
      const body = req.body || {};
      const patch: {
        automationEnabled?: boolean;
        mode?: 'test' | 'live';
        autoInvoiceSending?: boolean;
        autoCustomerReply?: boolean;
      } = {};
      if (typeof body.automationEnabled === 'boolean') patch.automationEnabled = body.automationEnabled;
      if (body.mode === 'test' || body.mode === 'live') patch.mode = body.mode;
      if (typeof body.autoInvoiceSending === 'boolean') patch.autoInvoiceSending = body.autoInvoiceSending;
      if (typeof body.autoCustomerReply === 'boolean') patch.autoCustomerReply = body.autoCustomerReply;
      waService.updateSettings(activeWorkspace.workspaceId, patch, req.sdUser!.fullName);
      res.json(waService.getAdminDashboard(activeWorkspace.workspaceId));
    } catch (err) {
      if (err instanceof WhatsAppServiceError) {
        return res.status(err.status).json({ error: err.message, code: err.code });
      }
      handleError(res, err);
    }
  });

  router.post('/settings/whatsapp/test', requireAuth('Settings'), async (req: AuthedRequest, res: Response) => {
    try {
      if (!req.sdUser!.isOwner) {
        return res.status(403).json({ error: 'Only the workspace owner can send a WhatsApp test message.' });
      }
      const to = String(req.body?.to || '').trim();
      const message = typeof req.body?.message === 'string' ? req.body.message : undefined;
      const result = await waService.sendTestMessage({
        tenantId: activeWorkspace.workspaceId,
        to,
        message,
        actorName: req.sdUser!.fullName,
      });
      res.status(result.ok ? 200 : 502).json({
        ...result,
        snapshot: waService.getAdminDashboard(activeWorkspace.workspaceId),
      });
    } catch (err) {
      if (err instanceof WhatsAppServiceError) {
        return res.status(err.status).json({ error: err.message, code: err.code });
      }
      handleError(res, err);
    }
  });

  router.put('/settings/whatsapp/customers/:customerId/consent', requireAuth('Settings'), (req: AuthedRequest, res: Response) => {
    try {
      const customerId = String(req.params.customerId || '');
      const exists = activeWorkspace.customers.some((c) => c.id === customerId);
      if (!exists) {
        return res.status(404).json({ error: 'Customer not found in this workspace.' });
      }
      const body = req.body || {};
      waService.setCustomerConsent({
        tenantId: activeWorkspace.workspaceId,
        customerId,
        whatsappNumber: String(body.whatsappNumber || ''),
        phoneVerified: Boolean(body.phoneVerified),
        whatsappOptIn: Boolean(body.whatsappOptIn),
        optedOut: Boolean(body.optedOut),
        authorized: body.authorized !== false,
        botPaused: Boolean(body.botPaused),
        botPausedReason: body.optedOut ? 'opted_out' : body.botPaused ? 'staff_paused' : '',
      });
      res.json(waService.getAdminDashboard(activeWorkspace.workspaceId));
    } catch (err) {
      if (err instanceof WhatsAppServiceError) {
        return res.status(err.status).json({ error: err.message, code: err.code });
      }
      handleError(res, err);
    }
  });

  router.post('/settings/whatsapp/customers/:customerId/session', requireAuth('Settings'), (req: AuthedRequest, res: Response) => {
    try {
      const customerId = String(req.params.customerId || '');
      const consent = waService.getCustomerConsent(activeWorkspace.workspaceId, customerId);
      if (!consent || !consent.phoneVerified || !consent.authorized || consent.optedOut) {
        return res.status(400).json({ error: 'Verify and authorize the customer WhatsApp number first before issuing a session.' });
      }
      const mode = req.body?.mode === 'live' ? 'live' : req.body?.mode === 'test' ? 'test' : waService.getSettings(activeWorkspace.workspaceId).mode;
      const ttlHours = Math.max(1, Math.min(168, Number(req.body?.ttlHours) || 24));
      waService.createVerifiedSession({
        tenantId: activeWorkspace.workspaceId,
        mode,
        customerId,
        whatsappNumber: consent.whatsappNumber,
        verificationChannel: 'staff_approved_device',
        ttlMs: ttlHours * 60 * 60 * 1000,
      });
      res.json(waService.getAdminDashboard(activeWorkspace.workspaceId));
    } catch (err) {
      if (err instanceof WhatsAppServiceError) {
        return res.status(err.status).json({ error: err.message, code: err.code });
      }
      handleError(res, err);
    }
  });

  router.post('/settings/whatsapp/customers/:customerId/resume', requireAuth('Settings'), (req: AuthedRequest, res: Response) => {
    try {
      const customerId = String(req.params.customerId || '');
      const consent = waService.getCustomerConsent(activeWorkspace.workspaceId, customerId);
      const mode = req.body?.mode === 'live' ? 'live' : req.body?.mode === 'test' ? 'test' : waService.getSettings(activeWorkspace.workspaceId).mode;
      const number = String(req.body?.whatsappNumber || consent?.whatsappNumber || '');
      waService.resumeBotForContact(activeWorkspace.workspaceId, mode, number, customerId);
      res.json(waService.getAdminDashboard(activeWorkspace.workspaceId));
    } catch (err) {
      if (err instanceof WhatsAppServiceError) {
        return res.status(err.status).json({ error: err.message, code: err.code });
      }
      handleError(res, err);
    }
  });

  router.post('/settings/whatsapp/tasks/:taskId/resolve', requireAuth('Settings'), (req: AuthedRequest, res: Response) => {
    try {
      waService.resolveStaffTask(activeWorkspace.workspaceId, String(req.params.taskId || ''));
      res.json(waService.getAdminDashboard(activeWorkspace.workspaceId));
    } catch (err) {
      if (err instanceof WhatsAppServiceError) {
        return res.status(err.status).json({ error: err.message, code: err.code });
      }
      handleError(res, err);
    }
  });

  // ===== WhatsApp / n8n Webhook & Signed 30-Min Invoice PDF Download =====
  router.post('/whatsapp/events', async (req: Request, res: Response) => {
    const waCfg = waService.getConfigSnapshot();
    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').split(',')[0].trim();
    const ipLimit = waService.getRateLimiter().check(`ip:${ip}`);
    if (!ipLimit.allowed) {
      res.setHeader('Retry-After', String(ipLimit.retryAfterSec));
      return res.status(429).json({ ok: false, error: 'rate_limit_exceeded' });
    }

    // Fail closed if WHATSAPP_EVENTS_TOKEN is not configured on the server
    if (!waCfg.eventsToken) {
      return res.status(503).json({ ok: false, error: 'whatsapp_events_unconfigured' });
    }
    if (!verifyBearerToken(req.headers.authorization, waCfg.eventsToken)) {
      return res.status(401).json({ ok: false, error: 'unauthorized' });
    }

    // Secondary per-phone_number_id rate limit to protect tenant quotas
    const rawPhoneId = typeof req.body?.phone_number_id === 'string' ? req.body.phone_number_id.trim() : '';
    if (rawPhoneId) {
      const phoneLimit = waService.getRateLimiter().check(`phone:${rawPhoneId}`);
      if (!phoneLimit.allowed) {
        res.setHeader('Retry-After', String(phoneLimit.retryAfterSec));
        return res.status(429).json({ ok: false, error: 'rate_limit_exceeded' });
      }
    }

    try {
      const result = await waService.processWebhookEvent(req.body);
      return res.status(200).json(result);
    } catch (err) {
      if (err instanceof WhatsAppServiceError) {
        return res.status(err.status).json({ ok: false, error: err.code });
      }
      return res.status(500).json({ ok: false, error: 'internal_error' });
    }
  });

  router.get('/whatsapp/pdf/:invoiceId', (req: Request, res: Response) => {
    const waCfg = waService.getConfigSnapshot();
    const invoiceId = String(req.params.invoiceId || '');
    const token = typeof req.query.token === 'string' ? req.query.token : '';
    if (!waCfg.pdfSigningSecret) {
      return res.status(503).json({ ok: false, error: 'pdf_signing_unconfigured' });
    }
    const verified = verifySignedInvoicePdfToken({
      invoiceId,
      token,
      signingSecret: waCfg.pdfSigningSecret,
    });
    if (!verified.ok) {
      return res.status(403).json({ ok: false, error: 'invalid_or_expired_token' });
    }
    const ws = waService.getWorkspace(verified.claims.t);
    if (!ws) {
      return res.status(404).json({ ok: false, error: 'not_found' });
    }
    const tx = ws.transactions.find((t) => t.id === verified.claims.i && t.type === 'jewellery_sale');
    if (!tx) {
      return res.status(404).json({ ok: false, error: 'not_found' });
    }
    const versionHash = computeInvoiceVersionHash(tx);
    if (versionHash.slice(0, 16) !== verified.claims.s) {
      return res.status(409).json({ ok: false, error: 'document_version_mismatch' });
    }
    const { buffer } = generateInvoicePdfBuffer(tx);
    const filename = sanitizeFilename(`Invoice-${tx.reference}.pdf`);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.status(200).send(buffer);
  });

  return router;
}

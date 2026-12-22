import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export interface StoredTrialAuth {
  loginId: string;
  passwordSalt: string;
  passwordHash: string;
  usingDefaultPassword: boolean;
  updatedAt: string;
}

export interface StoredSupabaseConnection {
  url: string;
  publishableKey: string;
  serviceKey: string;
  safeHost: string;
  connectedAt: string;
  lastCheckedAt: string;
  lastError: string | null;
}

export interface StoredSessionRecord {
  tokenHash: string;
  userId: string;
  deviceId: string;
  createdAt: number;
}

interface RuntimeConfigFile {
  version: 1;
  trialAuth: StoredTrialAuth;
  supabaseConnection: StoredSupabaseConnection | null;
  disconnectedByUser: boolean;
  sessions: StoredSessionRecord[];
}

export const DEFAULT_TRIAL_LOGIN_ID = 'admin';
export const DEFAULT_TRIAL_PASSWORD = 'silverdesk123';

const DATA_DIR = path.resolve(process.cwd(), '.data');
const CONFIG_PATH = path.join(DATA_DIR, 'silverdesk-runtime.json');

function hashPassword(password: string, saltHex: string): string {
  return crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), 64).toString('hex');
}

function createTrialAuth(loginId: string, password: string, usingDefault: boolean): StoredTrialAuth {
  const salt = crypto.randomBytes(16).toString('hex');
  return {
    loginId: loginId.trim().toLowerCase(),
    passwordSalt: salt,
    passwordHash: hashPassword(password, salt),
    usingDefaultPassword: usingDefault,
    updatedAt: new Date().toISOString(),
  };
}

export function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

function isPrivateOrBlockedHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase();
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.local') || h === '0.0.0.0' || h === '[::1]') return true;
  // IPv4 literal checks for loopback, private RFC1918, link-local / cloud metadata
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
  }
  return false;
}

export function validateSupabaseProjectUrl(rawUrl: string): { ok: true; cleanUrl: string; host: string } | { ok: false; error: string } {
  const trimmed = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) {
    return { ok: false, error: 'Enter your Supabase Project URL (e.g. https://xxxx.supabase.co).' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Supabase Project URL is not a valid URL.' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Supabase Project URL must start with https://.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Supabase Project URL must not contain embedded credentials.' };
  }
  if (isPrivateOrBlockedHost(parsed.hostname)) {
    return { ok: false, error: 'Supabase Project URL cannot point to a private or local network address.' };
  }
  return {
    ok: true,
    cleanUrl: `${parsed.protocol}//${parsed.host}`,
    host: parsed.host,
  };
}

/**
 * Perform a real HTTP connectivity check against Supabase before saving credentials.
 */
export async function verifySupabaseConnectivity(
  cleanUrl: string,
  publishableKey: string,
  timeoutMs = 8000
): Promise<{ ok: true } | { ok: false; error: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // /auth/v1/settings is publicly reachable with a valid Supabase anon/publishable key
    const res = await fetch(`${cleanUrl}/auth/v1/settings`, {
      method: 'GET',
      headers: {
        apikey: publishableKey,
        Authorization: `Bearer ${publishableKey}`,
      },
      signal: controller.signal,
    });
    if (res.status === 401 || res.status === 403) {
      return { ok: false, error: 'Supabase rejected the Publishable / Anon Key (HTTP ' + res.status + '). Check the key and try again.' };
    }
    if (!res.ok) {
      return { ok: false, error: `Supabase returned HTTP ${res.status}. Verify the Project URL and key.` };
    }
    return { ok: true };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return { ok: false, error: 'Connection to Supabase timed out. Check your Project URL and internet access.' };
    }
    return { ok: false, error: 'Could not reach Supabase. Double-check the Project URL.' };
  } finally {
    clearTimeout(timer);
  }
}

class RuntimeConfigStore {
  private data: RuntimeConfigFile;
  private loaded = false;

  constructor() {
    this.data = {
      version: 1,
      trialAuth: createTrialAuth(DEFAULT_TRIAL_LOGIN_ID, DEFAULT_TRIAL_PASSWORD, true),
      supabaseConnection: null,
      disconnectedByUser: false,
      sessions: [],
    };
  }

  private ensureLoaded() {
    if (this.loaded) return;
    this.loaded = true;
    try {
      if (fs.existsSync(CONFIG_PATH)) {
        const raw = fs.readFileSync(CONFIG_PATH, 'utf8');
        const parsed = JSON.parse(raw) as Partial<RuntimeConfigFile>;
        if (parsed && parsed.trialAuth && parsed.trialAuth.passwordHash && parsed.trialAuth.passwordSalt) {
          this.data = {
            version: 1,
            trialAuth: parsed.trialAuth,
            supabaseConnection: parsed.supabaseConnection ?? null,
            disconnectedByUser: Boolean(parsed.disconnectedByUser),
            sessions: Array.isArray(parsed.sessions) ? parsed.sessions.slice(-50) : [],
          };
          return;
        }
      }
    } catch {
      // Fall back to fresh default if corrupted; rewrite cleanly
    }
    this.persist();
  }

  private persist() {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
      const tmpPath = `${CONFIG_PATH}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(this.data, null, 2), { mode: 0o600 });
      fs.renameSync(tmpPath, CONFIG_PATH);
      try {
        fs.chmodSync(CONFIG_PATH, 0o600);
      } catch {
        // ignore chmod failures on restricted filesystems
      }
    } catch (err) {
      console.error('Failed to persist runtime config:', err instanceof Error ? err.message : 'unknown');
    }
  }

  // ===== Trial Owner Auth =====

  getTrialAuthInfo() {
    this.ensureLoaded();
    return {
      loginId: this.data.trialAuth.loginId,
      usingDefaultPassword: this.data.trialAuth.usingDefaultPassword,
      updatedAt: this.data.trialAuth.updatedAt,
    };
  }

  isTrialLoginIdentifier(rawId: string): boolean {
    this.ensureLoaded();
    const clean = String(rawId || '').trim().toLowerCase();
    return clean === this.data.trialAuth.loginId || clean === 'owner@silverdesk.local';
  }

  verifyTrialCredentials(rawId: string, password: string): boolean {
    this.ensureLoaded();
    if (!this.isTrialLoginIdentifier(rawId)) return false;
    if (!password) return false;
    try {
      const candidate = Buffer.from(hashPassword(password, this.data.trialAuth.passwordSalt), 'hex');
      const stored = Buffer.from(this.data.trialAuth.passwordHash, 'hex');
      if (candidate.length !== stored.length) return false;
      return crypto.timingSafeEqual(candidate, stored);
    } catch {
      return false;
    }
  }

  verifyTrialPassword(password: string): boolean {
    this.ensureLoaded();
    if (!password) return false;
    try {
      const candidate = Buffer.from(hashPassword(password, this.data.trialAuth.passwordSalt), 'hex');
      const stored = Buffer.from(this.data.trialAuth.passwordHash, 'hex');
      if (candidate.length !== stored.length) return false;
      return crypto.timingSafeEqual(candidate, stored);
    } catch {
      return false;
    }
  }

  updateTrialPassword(newPassword: string) {
    this.ensureLoaded();
    this.data.trialAuth = createTrialAuth(this.data.trialAuth.loginId, newPassword, false);
    this.persist();
    return this.getTrialAuthInfo();
  }

  // ===== Persistent Trial Sessions (survive reloads & restarts until explicit sign-out) =====

  saveSession(token: string, userId: string, deviceId: string) {
    this.ensureLoaded();
    const tokenHash = hashSessionToken(token);
    this.data.sessions = this.data.sessions.filter((s) => s.tokenHash !== tokenHash);
    this.data.sessions.push({
      tokenHash,
      userId,
      deviceId,
      createdAt: Date.now(),
    });
    if (this.data.sessions.length > 50) {
      this.data.sessions = this.data.sessions.slice(-50);
    }
    this.persist();
  }

  findSession(token: string): StoredSessionRecord | null {
    this.ensureLoaded();
    const tokenHash = hashSessionToken(token);
    return this.data.sessions.find((s) => s.tokenHash === tokenHash) ?? null;
  }

  deleteSession(token: string) {
    this.ensureLoaded();
    const tokenHash = hashSessionToken(token);
    const before = this.data.sessions.length;
    this.data.sessions = this.data.sessions.filter((s) => s.tokenHash !== tokenHash);
    if (this.data.sessions.length !== before) {
      this.persist();
    }
  }

  // ===== Persistent Supabase Connection =====

  getSavedSupabaseConnection(): StoredSupabaseConnection | null {
    this.ensureLoaded();
    return this.data.supabaseConnection ? { ...this.data.supabaseConnection } : null;
  }

  isDisconnectedByUser(): boolean {
    this.ensureLoaded();
    return this.data.disconnectedByUser;
  }

  saveSupabaseConnection(conn: { url: string; publishableKey: string; serviceKey: string; safeHost: string }) {
    this.ensureLoaded();
    const nowIso = new Date().toISOString();
    this.data.supabaseConnection = {
      url: conn.url,
      publishableKey: conn.publishableKey,
      serviceKey: conn.serviceKey,
      safeHost: conn.safeHost,
      connectedAt: nowIso,
      lastCheckedAt: nowIso,
      lastError: null,
    };
    this.data.disconnectedByUser = false;
    this.persist();
  }

  updateSupabaseCheckResult(error: string | null) {
    this.ensureLoaded();
    if (!this.data.supabaseConnection) return;
    this.data.supabaseConnection.lastCheckedAt = new Date().toISOString();
    this.data.supabaseConnection.lastError = error ? error.slice(0, 200) : null;
    // IMPORTANT: Never auto-clear supabaseConnection on check failure!
    this.persist();
  }

  disconnectSupabase() {
    this.ensureLoaded();
    this.data.supabaseConnection = null;
    this.data.disconnectedByUser = true;
    this.persist();
  }
}

export const runtimeConfig = new RuntimeConfigStore();

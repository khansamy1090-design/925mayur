import crypto from 'crypto';
import { z } from 'zod';
import { computePartyBalance } from '../shared/accounting.ts';
import { getTodayIST, toBigInt } from '../shared/exact.ts';
import type {
  Customer,
  InvoiceWhatsAppStatusSummary,
  TransactionRecord,
  WhatsAppCustomerConsentRow,
  WhatsAppEnvCheckItem,
  WhatsAppFailedLogRow,
  WhatsAppMessageLogRow,
  WhatsAppRuntimeSettings,
  WhatsAppSettingsSnapshot,
  WhatsAppStaffTaskRow,
} from '../shared/types.ts';
import type { SilverdeskWorkspace } from './store.ts';
import {
  computeInvoiceVersionHash,
  createSignedInvoicePdfUrl,
  generateInvoicePdfBuffer,
  INVOICE_ID_PATTERN,
  isAllowlistedHttpsUrl,
  PDF_URL_TTL_SECONDS,
} from './whatsappPdf.ts';

export type WhatsAppMode = 'test' | 'live';
export type WhatsAppIntent =
  | 'balance'
  | 'invoice'
  | 'payment'
  | 'order'
  | 'rate'
  | 'menu'
  | 'thanks'
  | 'other'
  | 'human'
  | 'stop';
export type WhatsAppDeliveryStatus = 'sent' | 'delivered' | 'read' | 'failed';
export type WhatsAppJobStatus =
  | 'pending'
  | 'preview'
  | 'accepted'
  | 'rejected'
  | 'duplicate_attempt'
  | 'unconfirmed'
  | 'cancelled'
  | 'needs_staff_review';
export type OrderStatus =
  | 'received'
  | 'processing'
  | 'ready'
  | 'shipped'
  | 'delivered'
  | 'cancelled';

export interface PhoneTenantMapping {
  tenantId: string;
  mode: WhatsAppMode;
  active?: boolean;
}

export interface WhatsAppConfig {
  sendEnabled: boolean;
  n8nInvoiceUrl: string;
  n8nInvoiceKey: string;
  n8nAllowedHosts: string[];
  eventsToken: string;
  pdfSigningSecret: string;
  pdfBaseUrl: string;
  pdfAllowedHosts: string[];
  phoneTenantMap: Record<string, PhoneTenantMapping>;
  defaultTenantId: string;
  defaultMode: WhatsAppMode;
  rateLimitMax: number;
  rateLimitWindowMs: number;
  requestTimeoutMs: number;
}

export interface CustomerConsentRecord {
  tenantId: string;
  customerId: string;
  whatsappNumber: string; // E.164
  phoneVerified: boolean;
  whatsappOptIn: boolean;
  optedOut: boolean;
  optedOutAt: string | null;
  authorized: boolean;
  botPaused: boolean;
  botPausedAt: string | null;
  botPausedReason: string;
  updatedAt: string;
}

export interface PhoneSuppressionRecord {
  tenantId: string;
  mode: WhatsAppMode;
  whatsappNumber: string;
  optedOut: boolean;
  botPaused: boolean;
  pauseReason: string;
  sourceMessageId: string | null;
  updatedAt: string;
}

export interface VerifiedCustomerSession {
  id: string;
  tenantId: string;
  mode: WhatsAppMode;
  customerId: string;
  whatsappNumber: string;
  verificationChannel: 'portal_auth' | 'in_store_verified' | 'staff_approved_device' | 'oauth_verified';
  verifiedAt: string;
  verifiedUntil: string;
  revokedAt: string | null;
}

export interface ApprovedSilverRate {
  tenantId: string;
  purity: string;
  ratePaisePerGram: number;
  approved: boolean;
  asOf: string; // ISO timestamp
}

export interface CustomerOrderRecord {
  tenantId: string;
  mode: WhatsAppMode;
  customerId: string;
  orderRef: string;
  status: OrderStatus;
  updatedAt: string;
}

export interface StaffTaskRecord {
  id: string;
  tenantId: string;
  mode: WhatsAppMode;
  customerId: string | null;
  whatsappNumber: string;
  sourceMessageId: string | null;
  reason: 'human_handoff' | 'invoice_review';
  invoiceId: string | null;
  notes: string;
  status: 'open' | 'in_progress' | 'resolved';
  createdAt: string;
  resolvedAt: string | null;
}

export interface OutboundInvoicePayload {
  event: 'invoice.finalized';
  invoice_id: string;
  invoice_number: string;
  customer_name: string;
  whatsapp_number: string;
  phone_verified: boolean;
  whatsapp_opt_in: boolean;
  currency: 'INR';
  total_paise: number;
  paid_paise: number;
  due_paise: number;
  pdf_url: string;
  pdf_expires_at: string;
}

export interface DispatchJobRecord {
  id: string;
  tenantId: string;
  invoiceId: string;
  invoiceNumber: string;
  environment: WhatsAppMode;
  customerId: string;
  customerName: string;
  whatsappNumber: string | null;
  phoneVerified: boolean;
  whatsappOptIn: boolean;
  currency: 'INR';
  totalPaise: number;
  paidPaise: number;
  duePaise: number;
  pdfSha256: string | null;
  pdfExpiresAt: string | null;
  status: WhatsAppJobStatus;
  deliveryStatus: WhatsAppDeliveryStatus | null;
  deliveryStatusAt: string | null;
  deliveryErrorCode: string | null;
  providerMessageId: string | null;
  reconciliationRequired: boolean;
  reconciliationNote: string;
  staffReviewReason: string;
  lastHttpStatus: number | null;
  lastErrorCode: string | null;
  attempts: number;
  createdAt: string;
  updatedAt: string;
}

export interface StatusReceiptRecord {
  id: string;
  tenantId: string;
  mode: WhatsAppMode;
  event: 'whatsapp.status';
  phoneNumberId: string;
  messageId: string;
  timestamp: number; // Unix seconds
  status: WhatsAppDeliveryStatus;
  errorCode: string | null;
  dispatchJobId: string | null;
  reconciled: boolean;
  createdAt: string;
}

interface InboundIdempotencyEntry {
  key: string;
  response: InboundResponsePayload;
  expiresAtMs: number | null;
  createdAtMs: number;
}

export interface InboundResponsePayload {
  ok: true;
  phone_number_id: string;
  message_id: string;
  from: string;
  intent: WhatsAppIntent;
  bot_paused: boolean;
  verified: boolean;
  authorized: boolean;
  verified_until: string | null;
  data: Record<string, unknown>;
}

export interface StatusResponsePayload {
  ok: true;
  phone_number_id: string;
  message_id: string;
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

const STATUS_RANK: Record<WhatsAppDeliveryStatus, number> = {
  failed: 0,
  sent: 1,
  delivered: 2,
  read: 3,
};

const RECONCILE_MSG = 'Reconcile in ChakraHQ before any resend.';

// ===== Zod Validation Schemas =====

const unixSecondsSchema = z
  .number()
  .int()
  .refine((n) => n >= 1_000_000_000 && n <= 4_102_444_800, {
    message: 'Timestamp must be valid Unix seconds.',
  });

const e164StringSchema = z
  .string()
  .trim()
  .min(7)
  .max(24)
  .refine((v) => normalizeWhatsappNumber(v) !== null, {
    message: 'Phone number must be valid E.164 format.',
  });

export const inboundEventSchema = z
  .object({
    event: z.literal('whatsapp.inbound'),
    mode: z.enum(['test', 'live']),
    phone_number_id: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/),
    message_id: z.string().trim().min(1).max(160).regex(/^[A-Za-z0-9._:@=-]+$/),
    timestamp: unixSecondsSchema,
    from: e164StringSchema,
    intent: z.enum(['balance', 'invoice', 'payment', 'order', 'rate', 'menu', 'thanks', 'other', 'human', 'stop']),
  })
  .strict();

export const statusEventSchema = z
  .object({
    event: z.literal('whatsapp.status'),
    mode: z.enum(['test', 'live']),
    phone_number_id: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/),
    message_id: z.string().trim().min(1).max(160).regex(/^[A-Za-z0-9._:@=-]+$/),
    timestamp: unixSecondsSchema,
    status: z.enum(['sent', 'delivered', 'read', 'failed']),
    error_code: z.string().trim().max(100).nullable().optional(),
  })
  .strict();

export const whatsappEventSchema = z.discriminatedUnion('event', [inboundEventSchema, statusEventSchema]);

// ===== Helpers: Normalization, Timing-Safe Auth, Redaction, Rate Limit =====

export function normalizeWhatsappNumber(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = String(raw).trim().replace(/[\s()-]/g, '');
  if (!cleaned) return null;
  const withPlus = cleaned.startsWith('+') ? cleaned : `+${cleaned}`;
  if (!/^\+[1-9]\d{6,14}$/.test(withPlus)) return null;
  return withPlus;
}

export function verifyBearerToken(authHeader: string | undefined, expectedToken: string): boolean {
  if (!expectedToken || !authHeader) return false;
  const m = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!m) return false;
  const provided = m[1].trim();
  if (!provided) return false;
  const a = crypto.createHash('sha256').update(provided, 'utf8').digest();
  const b = crypto.createHash('sha256').update(expectedToken, 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

const SENSITIVE_KEYS = new Set([
  'authorization',
  'x-dashboard-key',
  'token',
  'pdf_url',
  'pdfurl',
  'n8n_invoice_key',
  'whatsapp_events_token',
  'whatsapp_pdf_signing_secret',
  'raw_text',
  'text',
  'body',
  'message',
  'chat',
  'total_paise',
  'paid_paise',
  'due_paise',
  'rate_paise_per_gram',
  'from',
  'whatsapp_number',
  'mobile',
  'otp',
  'pin',
  'secret',
  'password',
]);

function maskPhone(val: string): string {
  const digits = val.replace(/\D/g, '');
  if (digits.length < 4) return '[REDACTED_PHONE]';
  return `***${digits.slice(-2)}`;
}

/** Redact raw chat text, PDF signed links, financial data, phone numbers, and secrets before logging. */
export function redactForLog(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    // Scrub any token query params or Bearer tokens embedded in strings
    let out = value
      .replace(/([?&]token=)[^&\s]+/gi, '$1[REDACTED]')
      .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]');
    if (/^https?:\/\/.+\/api\/whatsapp\/pdf\//i.test(out)) {
      return '[REDACTED_PDF_URL]';
    }
    return out;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactForLog(item));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const lower = k.toLowerCase();
      if (lower === 'from' || lower === 'whatsapp_number' || lower === 'mobile') {
        out[k] = typeof v === 'string' ? maskPhone(v) : '[REDACTED]';
      } else if (lower === 'pdf_url' || lower === 'pdfurl') {
        out[k] = '[REDACTED_PDF_URL]';
      } else if (SENSITIVE_KEYS.has(lower)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactForLog(v);
      }
    }
    return out;
  }
  return value;
}

export class SlidingWindowRateLimiter {
  private buckets = new Map<string, { count: number; resetAt: number }>();
  private maxRequests: number;
  private windowMs: number;

  constructor(maxRequests = 60, windowMs = 60_000) {
    this.maxRequests = Math.max(1, maxRequests);
    this.windowMs = Math.max(1000, windowMs);
  }

  check(key: string, nowMs = Date.now()): { allowed: boolean; retryAfterSec: number } {
    const entry = this.buckets.get(key);
    if (!entry || nowMs >= entry.resetAt) {
      this.buckets.set(key, { count: 1, resetAt: nowMs + this.windowMs });
      return { allowed: true, retryAfterSec: 0 };
    }
    if (entry.count >= this.maxRequests) {
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - nowMs) / 1000)) };
    }
    entry.count += 1;
    return { allowed: true, retryAfterSec: 0 };
  }

  reset() {
    this.buckets.clear();
  }
}

function parseAllowedHosts(raw: string | undefined, fallbackBaseUrl?: string): string[] {
  const hosts = String(raw || '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  if (hosts.length > 0) return hosts;
  if (fallbackBaseUrl) {
    try {
      const parsed = new URL(fallbackBaseUrl);
      if (parsed.protocol === 'https:' && parsed.hostname) {
        return [parsed.hostname.toLowerCase()];
      }
    } catch {
      // ignore invalid URL
    }
  }
  return [];
}

function parsePhoneTenantMap(raw: string | undefined): Record<string, PhoneTenantMapping> {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, PhoneTenantMapping> = {};
    for (const [phoneId, entry] of Object.entries(parsed)) {
      if (!entry || typeof entry !== 'object') continue;
      const e = entry as Record<string, unknown>;
      if (typeof e.tenantId === 'string' && e.tenantId.trim() && (e.mode === 'test' || e.mode === 'live')) {
        out[phoneId.trim()] = {
          tenantId: e.tenantId.trim(),
          mode: e.mode,
          active: e.active !== false,
        };
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function loadWhatsAppConfigFromEnv(): WhatsAppConfig {
  const pdfBaseUrl = (process.env.WHATSAPP_PDF_BASE_URL || '').trim();
  const n8nInvoiceUrl = (process.env.N8N_INVOICE_URL || '').trim();
  return {
    // Strictly disabled by default!
    sendEnabled: process.env.WHATSAPP_SEND_ENABLED === 'true',
    n8nInvoiceUrl,
    n8nInvoiceKey: (process.env.N8N_INVOICE_KEY || '').trim(),
    n8nAllowedHosts: parseAllowedHosts(process.env.N8N_ALLOWED_HOSTS, n8nInvoiceUrl),
    eventsToken: (process.env.WHATSAPP_EVENTS_TOKEN || '').trim(),
    pdfSigningSecret: (process.env.WHATSAPP_PDF_SIGNING_SECRET || '').trim(),
    pdfBaseUrl,
    pdfAllowedHosts: parseAllowedHosts(process.env.WHATSAPP_PDF_ALLOWED_HOSTS, pdfBaseUrl),
    phoneTenantMap: parsePhoneTenantMap(process.env.WHATSAPP_PHONE_TENANT_MAP),
    defaultTenantId: (process.env.WHATSAPP_DEFAULT_TENANT_ID || 'ws_default').trim() || 'ws_default',
    defaultMode: process.env.WHATSAPP_DEFAULT_MODE === 'live' ? 'live' : 'test',
    rateLimitMax: Math.max(1, Number(process.env.WHATSAPP_RATE_LIMIT_MAX) || 60),
    rateLimitWindowMs: Math.max(1000, Number(process.env.WHATSAPP_RATE_LIMIT_WINDOW_MS) || 60_000),
    requestTimeoutMs: 10_000,
  };
}

// ===== Safe BigInt -> integer paise conversion =====

function toSafePaiseInt(val: bigint): number | null {
  if (val > BigInt(Number.MAX_SAFE_INTEGER) || val < BigInt(Number.MIN_SAFE_INTEGER)) {
    return null;
  }
  return Number(val);
}

export interface InvoicePaymentComputation {
  eligible: boolean;
  reason: string;
  totalPaise: number;
  paidPaise: number;
  duePaise: number;
}

/**
 * Compute remaining balance on THIS invoice only.
 * Routes reversed, unpriced-silver, overpaid, adjusted, mismatched, or invalid records to staff!
 */
export function computeInvoicePaymentSummary(
  transactions: TransactionRecord[],
  tx: TransactionRecord
): InvoicePaymentComputation {
  const totalBig = toBigInt(tx.totalAmountPaise);
  const totalSafe = toSafePaiseInt(totalBig);

  if (tx.type !== 'jewellery_sale') {
    return { eligible: false, reason: 'not_sales_invoice', totalPaise: totalSafe ?? 0, paidPaise: 0, duePaise: 0 };
  }
  if (tx.isReversal || tx.reversedByTxId) {
    return { eligible: false, reason: 'invoice_reversed', totalPaise: totalSafe ?? 0, paidPaise: 0, duePaise: 0 };
  }
  if (toBigInt(tx.unpricedFineMg) > 0n) {
    return { eligible: false, reason: 'unpriced_silver_ambiguous', totalPaise: totalSafe ?? 0, paidPaise: 0, duePaise: totalSafe ?? 0 };
  }
  if (totalSafe === null || totalBig <= 0n) {
    return { eligible: false, reason: 'invoice_zero_or_invalid_total', totalPaise: 0, paidPaise: 0, duePaise: 0 };
  }

  let paidBig = 0n;
  const linked = transactions.filter((t) => t.linkedInvoiceId === tx.id);
  for (const p of linked) {
    if (p.partyId !== tx.partyId) {
      return { eligible: false, reason: 'invoice_payment_mismatch', totalPaise: totalSafe, paidPaise: 0, duePaise: totalSafe };
    }
    if (p.isReversal || p.reversedByTxId) {
      return { eligible: false, reason: 'invoice_adjusted_or_ambiguous', totalPaise: totalSafe, paidPaise: 0, duePaise: totalSafe };
    }
    if (toBigInt(p.rateCutAmountPaise) > 0n || toBigInt(p.physicalFineInMg) > 0n || toBigInt(p.physicalFineOutMg) > 0n) {
      return { eligible: false, reason: 'invoice_adjusted_or_ambiguous', totalPaise: totalSafe, paidPaise: 0, duePaise: totalSafe };
    }
    const cashOut = toBigInt(p.cashOutPaise);
    if (cashOut > 0n) {
      return { eligible: false, reason: 'invoice_adjusted_or_ambiguous', totalPaise: totalSafe, paidPaise: 0, duePaise: totalSafe };
    }
    paidBig += toBigInt(p.cashInPaise);
  }

  const paidSafe = toSafePaiseInt(paidBig);
  if (paidSafe === null || paidBig < 0n) {
    return { eligible: false, reason: 'invoice_payment_invalid', totalPaise: totalSafe, paidPaise: 0, duePaise: totalSafe };
  }
  if (paidBig > totalBig) {
    return {
      eligible: false,
      reason: 'invoice_overpaid',
      totalPaise: totalSafe,
      paidPaise: paidSafe,
      duePaise: toSafePaiseInt(totalBig - paidBig) ?? 0,
    };
  }

  const dueSafe = toSafePaiseInt(totalBig - paidBig)!;
  return { eligible: true, reason: '', totalPaise: totalSafe, paidPaise: paidSafe, duePaise: dueSafe };
}

export class WhatsAppServiceError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface WhatsAppServiceOptions {
  config?: () => WhatsAppConfig;
  fetchImpl?: FetchLike;
  now?: () => number;
  log?: (level: 'info' | 'warn' | 'error', event: string, meta?: Record<string, unknown>) => void;
  /** Optional hook to simulate task storage failures during tests */
  onPersistTask?: (task: StaffTaskRecord) => void | Promise<void>;
}

/**
 * Server-only WhatsApp integration orchestrator.
 * Strictly separates test/live modes, enforces tenant isolation by phone_number_id,
 * keeps sending disabled by default, redacts logs, and never mutates ledger/invoices/payments.
 */
export class WhatsAppService {
  private workspaces = new Map<string, SilverdeskWorkspace>();
  private consents = new Map<string, CustomerConsentRecord>(); // `${tenantId}::${customerId}`
  private suppressions = new Map<string, PhoneSuppressionRecord>(); // `${tenantId}::${mode}::${e164}`
  private sessions = new Map<string, VerifiedCustomerSession>(); // session id
  private approvedRates = new Map<string, ApprovedSilverRate[]>(); // tenantId -> list
  private orders = new Map<string, CustomerOrderRecord[]>(); // `${tenantId}::${mode}::${customerId}`
  private pdfMediaIds = new Map<string, string>(); // `${tenantId}::${env}::${invoiceId}` -> media_id
  private staffTasks: StaffTaskRecord[] = [];
  private dispatchJobs = new Map<string, DispatchJobRecord>(); // `${tenantId}::${env}::${invoiceId}`
  private inboundLog = new Map<string, InboundIdempotencyEntry>(); // `${tenantId}::${mode}::whatsapp.inbound::${messageId}`
  private statusReceipts = new Map<string, StatusReceiptRecord>(); // `${tenantId}::${mode}::whatsapp.status::${messageId}::${status}::${timestamp}`
  private runtimeSettings = new Map<string, WhatsAppRuntimeSettings>(); // tenantId -> runtime toggles (default ALL OFF)
  private lastSuccessfulConnection = new Map<string, string>(); // tenantId -> ISO timestamp
  private lastConnectionError = new Map<string, string>(); // tenantId -> redacted error code/message
  private messageHistory: Array<WhatsAppMessageLogRow & { tenantId: string; note?: string }> = [];
  private rateLimiter: SlidingWindowRateLimiter;

  private getConfig: () => WhatsAppConfig;
  private fetchImpl: FetchLike;
  private now: () => number;
  private log: (level: 'info' | 'warn' | 'error', event: string, meta?: Record<string, unknown>) => void;
  private onPersistTask?: (task: StaffTaskRecord) => void | Promise<void>;

  constructor(options: WhatsAppServiceOptions = {}) {
    this.getConfig = options.config ?? loadWhatsAppConfigFromEnv;
    this.fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
    this.now = options.now ?? (() => Date.now());
    this.log =
      options.log ??
      ((level, event, meta) => {
        const line = JSON.stringify({ level, event, ...(meta ? (redactForLog(meta) as Record<string, unknown>) : {}) });
        if (level === 'error') console.error(line);
        else if (level === 'warn') console.warn(line);
        else console.log(line);
      });
    this.onPersistTask = options.onPersistTask;
    const cfg = this.getConfig();
    this.rateLimiter = new SlidingWindowRateLimiter(cfg.rateLimitMax, cfg.rateLimitWindowMs);
  }

  registerWorkspace(tenantId: string, workspace: SilverdeskWorkspace) {
    this.workspaces.set(tenantId, workspace);
  }

  getWorkspace(tenantId: string): SilverdeskWorkspace | null {
    return this.workspaces.get(tenantId) ?? null;
  }

  getRateLimiter(): SlidingWindowRateLimiter {
    return this.rateLimiter;
  }

  getConfigSnapshot(): WhatsAppConfig {
    return this.getConfig();
  }

  // ===== Runtime Automation Settings (Strictly Disabled by Default) =====

  getSettings(tenantId: string): WhatsAppRuntimeSettings {
    const existing = this.runtimeSettings.get(tenantId);
    if (existing) return { ...existing };
    const cfg = this.getConfig();
    return {
      automationEnabled: false,
      mode: cfg.defaultMode,
      autoInvoiceSending: false,
      autoCustomerReply: false,
      updatedAt: null,
      updatedBy: null,
    };
  }

  updateSettings(
    tenantId: string,
    patch: Partial<Pick<WhatsAppRuntimeSettings, 'automationEnabled' | 'mode' | 'autoInvoiceSending' | 'autoCustomerReply'>>,
    actorName = 'Owner'
  ): WhatsAppRuntimeSettings {
    const current = this.getSettings(tenantId);
    const next: WhatsAppRuntimeSettings = {
      automationEnabled:
        typeof patch.automationEnabled === 'boolean' ? patch.automationEnabled : current.automationEnabled,
      mode: patch.mode === 'live' || patch.mode === 'test' ? patch.mode : current.mode,
      autoInvoiceSending:
        typeof patch.autoInvoiceSending === 'boolean' ? patch.autoInvoiceSending : current.autoInvoiceSending,
      autoCustomerReply:
        typeof patch.autoCustomerReply === 'boolean' ? patch.autoCustomerReply : current.autoCustomerReply,
      updatedAt: new Date(this.now()).toISOString(),
      updatedBy: actorName,
    };
    this.runtimeSettings.set(tenantId, next);
    this.log('info', 'whatsapp.settings.updated', {
      tenantId,
      automationEnabled: next.automationEnabled,
      mode: next.mode,
      autoInvoiceSending: next.autoInvoiceSending,
      autoCustomerReply: next.autoCustomerReply,
    });
    return { ...next };
  }

  private recordHistory(entry: Omit<WhatsAppMessageLogRow, 'id'> & { tenantId: string; note?: string }) {
    this.messageHistory.unshift({
      ...entry,
      id: `wlog_${crypto.randomUUID()}`,
    });
    if (this.messageHistory.length > 500) {
      this.messageHistory.length = 500;
    }
  }

  private recordConnectionSuccess(tenantId: string, iso?: string) {
    this.lastSuccessfulConnection.set(tenantId, iso || new Date(this.now()).toISOString());
    this.lastConnectionError.delete(tenantId);
  }

  private recordConnectionError(tenantId: string, code: string) {
    this.lastConnectionError.set(tenantId, String(code).slice(0, 120));
  }

  resolveStaffTask(tenantId: string, taskId: string): StaffTaskRecord {
    const task = this.staffTasks.find((t) => t.tenantId === tenantId && t.id === taskId);
    if (!task) {
      throw new WhatsAppServiceError(404, 'task_not_found', 'Support task not found.');
    }
    task.status = 'resolved';
    task.resolvedAt = new Date(this.now()).toISOString();
    return { ...task };
  }

  /** Read-only derived map of latest WhatsApp delivery status per invoice (never mutates ledger). */
  getInvoiceStatusMap(tenantId: string): Record<string, InvoiceWhatsAppStatusSummary> {
    const activeMode = this.getSettings(tenantId).mode;
    const out: Record<string, InvoiceWhatsAppStatusSummary> = {};
    for (const job of this.dispatchJobs.values()) {
      if (job.tenantId !== tenantId) continue;
      const existing = out[job.invoiceId];
      // Prefer active mode job, otherwise latest updatedAt
      const shouldReplace =
        !existing ||
        (job.environment === activeMode && existing.environment !== activeMode) ||
        (job.environment === existing.environment && job.updatedAt >= existing.updatedAt) ||
        (existing.environment !== activeMode && job.updatedAt > existing.updatedAt);
      if (shouldReplace) {
        out[job.invoiceId] = {
          invoiceId: job.invoiceId,
          invoiceNumber: job.invoiceNumber,
          environment: job.environment,
          status: job.status,
          deliveryStatus: job.deliveryStatus,
          deliveryStatusAt: job.deliveryStatusAt,
          deliveryErrorCode: job.deliveryErrorCode,
          providerMessageId: job.providerMessageId,
          reconciliationRequired: job.reconciliationRequired,
          reconciliationNote: job.reconciliationNote,
          staffReviewReason: job.staffReviewReason,
          lastErrorCode: job.lastErrorCode,
          attempts: job.attempts,
          updatedAt: job.updatedAt,
        };
      }
    }
    return out;
  }

  /** Build safe, zero-secret admin snapshot for Settings -> WhatsApp Integration. */
  getAdminDashboard(tenantId: string): WhatsAppSettingsSnapshot {
    const cfg = this.getConfig();
    const settings = this.getSettings(tenantId);
    const ws = this.getWorkspace(tenantId);
    const nowMs = this.now();

    const n8nUrlCheck = cfg.n8nInvoiceUrl ? isAllowlistedHttpsUrl(cfg.n8nInvoiceUrl, cfg.n8nAllowedHosts) : { ok: false };
    const pdfBaseCheck = cfg.pdfBaseUrl ? isAllowlistedHttpsUrl(cfg.pdfBaseUrl, cfg.pdfAllowedHosts) : { ok: false };
    const phoneMappingCount = Object.values(cfg.phoneTenantMap).filter((m) => m.active !== false).length;

    const envChecks: WhatsAppEnvCheckItem[] = [
      {
        key: 'WHATSAPP_SEND_ENABLED',
        label: 'Server send gate',
        configured: cfg.sendEnabled,
        detail: cfg.sendEnabled ? 'Enabled in server environment' : 'Disabled (set WHATSAPP_SEND_ENABLED=true after testing)',
      },
      {
        key: 'N8N_INVOICE_URL',
        label: 'n8n invoice webhook URL',
        configured: Boolean(n8nUrlCheck.ok),
        detail: !cfg.n8nInvoiceUrl
          ? 'Missing'
          : n8nUrlCheck.ok
          ? `Allowlisted HTTPS (${cfg.n8nAllowedHosts.join(', ')})`
          : 'Invalid or host not in N8N_ALLOWED_HOSTS',
      },
      {
        key: 'N8N_INVOICE_KEY',
        label: 'n8n dashboard secret key',
        configured: cfg.n8nInvoiceKey.length > 0,
        detail: cfg.n8nInvoiceKey.length > 0 ? 'Configured on server (hidden)' : 'Missing',
      },
      {
        key: 'WHATSAPP_EVENTS_TOKEN',
        label: 'Webhook bearer token',
        configured: cfg.eventsToken.length > 0,
        detail: cfg.eventsToken.length > 0 ? 'Configured on server (hidden)' : 'Missing',
      },
      {
        key: 'WHATSAPP_PDF_SIGNING_SECRET',
        label: 'PDF URL signing secret',
        configured: cfg.pdfSigningSecret.length >= 16,
        detail:
          cfg.pdfSigningSecret.length >= 16
            ? 'Configured on server (hidden)'
            : cfg.pdfSigningSecret.length > 0
            ? 'Too short (min 16 characters)'
            : 'Missing',
      },
      {
        key: 'WHATSAPP_PDF_BASE_URL',
        label: 'Signed PDF HTTPS origin',
        configured: Boolean(pdfBaseCheck.ok),
        detail: !cfg.pdfBaseUrl
          ? 'Missing'
          : pdfBaseCheck.ok
          ? `Allowlisted HTTPS (${cfg.pdfAllowedHosts.join(', ')})`
          : 'Invalid or host not in WHATSAPP_PDF_ALLOWED_HOSTS',
      },
      {
        key: 'WHATSAPP_PHONE_TENANT_MAP',
        label: 'Phone number tenant map',
        configured: phoneMappingCount > 0,
        detail: phoneMappingCount > 0 ? `${phoneMappingCount} mapped business number${phoneMappingCount === 1 ? '' : 's'}` : 'Missing',
      },
    ];

    const allRequiredConfigured = envChecks
      .filter((c) => c.key !== 'WHATSAPP_SEND_ENABLED')
      .every((c) => c.configured);

    const lastConnAt = this.lastSuccessfulConnection.get(tenantId) ?? null;
    const lastConnErr = this.lastConnectionError.get(tenantId) ?? null;

    let statusLabel: WhatsAppSettingsSnapshot['statusLabel'] = 'Not configured';
    let statusTone: WhatsAppSettingsSnapshot['statusTone'] = 'neutral';
    if (!allRequiredConfigured) {
      statusLabel = 'Not configured';
      statusTone = 'neutral';
    } else if (lastConnErr && settings.automationEnabled) {
      statusLabel = 'Error';
      statusTone = 'red';
    } else if (!settings.automationEnabled) {
      statusLabel = 'Disabled';
      statusTone = 'amber';
    } else if (!cfg.sendEnabled) {
      statusLabel = 'Env send gate off';
      statusTone = 'amber';
    } else if (settings.mode === 'live') {
      statusLabel = 'Live mode ready';
      statusTone = 'green';
    } else {
      statusLabel = 'Test mode ready';
      statusTone = 'green';
    }

    const consents: WhatsAppCustomerConsentRow[] = (ws?.customers ?? []).map((cust) => {
      const c = this.consents.get(this.consentKey(tenantId, cust.id));
      const waNum = c?.whatsappNumber || normalizeWhatsappNumber(cust.mobile) || '';
      const activeSess =
        c && c.phoneVerified && c.authorized
          ? this.getActiveVerifiedSession(tenantId, settings.mode, cust.id, c.whatsappNumber, nowMs)
          : null;
      return {
        customerId: cust.id,
        customerCode: cust.code,
        customerName: cust.name,
        registeredMobile: cust.mobile,
        whatsappNumber: waNum,
        phoneVerified: Boolean(c?.phoneVerified),
        whatsappOptIn: Boolean(c?.whatsappOptIn && !c?.optedOut),
        optedOut: Boolean(c?.optedOut),
        authorized: c ? c.authorized : false,
        botPaused: Boolean(c?.botPaused),
        botPausedReason: c?.botPausedReason || '',
        activeSessionUntil: activeSess ? activeSess.verifiedUntil : null,
        updatedAt: c?.updatedAt ?? null,
      };
    });

    const deliveries: InvoiceWhatsAppStatusSummary[] = [...this.dispatchJobs.values()]
      .filter((j) => j.tenantId === tenantId)
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
      .map((job) => ({
        invoiceId: job.invoiceId,
        invoiceNumber: job.invoiceNumber,
        environment: job.environment,
        status: job.status,
        deliveryStatus: job.deliveryStatus,
        deliveryStatusAt: job.deliveryStatusAt,
        deliveryErrorCode: job.deliveryErrorCode,
        providerMessageId: job.providerMessageId,
        reconciliationRequired: job.reconciliationRequired,
        reconciliationNote: job.reconciliationNote,
        staffReviewReason: job.staffReviewReason,
        lastErrorCode: job.lastErrorCode,
        attempts: job.attempts,
        updatedAt: job.updatedAt,
      }));

    const messageHistory: WhatsAppMessageLogRow[] = this.messageHistory
      .filter((m) => m.tenantId === tenantId)
      .slice(0, 150)
      .map(({ tenantId: _t, note: _n, ...row }) => row);

    const failedLogs: WhatsAppFailedLogRow[] = [];
    for (const d of deliveries) {
      if (
        d.status === 'rejected' ||
        d.status === 'unconfirmed' ||
        d.status === 'duplicate_attempt' ||
        d.status === 'needs_staff_review' ||
        d.deliveryStatus === 'failed'
      ) {
        failedLogs.push({
          id: `fail_job_${d.invoiceId}_${d.environment}`,
          source: d.deliveryStatus === 'failed' ? 'delivery' : 'dispatch',
          mode: d.environment,
          reference: d.invoiceNumber,
          maskedPhone: maskPhone(this.dispatchJobs.get(this.jobKey(tenantId, d.environment, d.invoiceId))?.whatsappNumber || ''),
          status: d.deliveryStatus === 'failed' ? 'failed' : d.status,
          errorCode: d.deliveryErrorCode || d.lastErrorCode || d.staffReviewReason || 'unknown_error',
          reconciliationRequired: d.reconciliationRequired,
          note: d.reconciliationNote || (d.staffReviewReason ? `Staff review: ${d.staffReviewReason}` : ''),
          timestamp: d.deliveryStatusAt || d.updatedAt,
        });
      }
    }
    for (const m of this.messageHistory) {
      if (m.tenantId === tenantId && m.event === 'whatsapp.test' && m.status !== 'accepted') {
        failedLogs.push({
          id: `fail_test_${m.id}`,
          source: 'test',
          mode: m.mode,
          reference: m.reference,
          maskedPhone: m.maskedPhone,
          status: m.status,
          errorCode: m.errorCode || 'test_send_failed',
          reconciliationRequired: m.reconciliationRequired,
          note: m.note || (m.reconciliationRequired ? RECONCILE_MSG : ''),
          timestamp: m.timestamp,
        });
      }
    }
    failedLogs.sort((a, b) => (a.timestamp < b.timestamp ? 1 : -1));

    const staffTasks: WhatsAppStaffTaskRow[] = [...this.staffTasks]
      .filter((t) => t.tenantId === tenantId)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
      .map((t) => {
        const cust = t.customerId ? ws?.customers.find((c) => c.id === t.customerId) : undefined;
        const inv = t.invoiceId ? ws?.transactions.find((tx) => tx.id === t.invoiceId) : undefined;
        return {
          id: t.id,
          mode: t.mode,
          customerId: t.customerId,
          customerName: cust?.name ?? null,
          whatsappNumber: t.whatsappNumber,
          reason: t.reason,
          invoiceId: t.invoiceId,
          invoiceNumber: inv?.reference ?? null,
          notes: t.notes,
          status: t.status,
          createdAt: t.createdAt,
          resolvedAt: t.resolvedAt,
        };
      });

    return {
      statusLabel,
      statusTone,
      envSendEnabled: cfg.sendEnabled,
      allRequiredConfigured,
      lastSuccessfulConnectionAt: lastConnAt,
      lastConnectionError: lastConnErr,
      n8nAllowedHosts: cfg.n8nAllowedHosts,
      pdfAllowedHosts: cfg.pdfAllowedHosts,
      phoneMappingCount,
      settings,
      envChecks,
      consents,
      deliveries,
      messageHistory,
      failedLogs,
      staffTasks,
    };
  }

  /**
   * Real outbound test message to the configured n8n webhook.
   * Never simulates success — returns an honest error if disabled or unconfigured.
   */
  async sendTestMessage(params: {
    tenantId: string;
    to: string;
    message?: string;
    actorName?: string;
  }): Promise<{ ok: boolean; state: string; messageId?: string; error?: string }> {
    const e164 = normalizeWhatsappNumber(params.to);
    if (!e164) {
      throw new WhatsAppServiceError(400, 'invalid_phone', 'Enter a valid E.164 recipient WhatsApp number (e.g. +919876543210).');
    }
    const cfg = this.getConfig();
    const settings = this.getSettings(params.tenantId);
    const nowIso = new Date(this.now()).toISOString();
    const testRef = `TEST-${Date.now().toString(36).toUpperCase()}`;

    if (!settings.automationEnabled) {
      throw new WhatsAppServiceError(409, 'automation_disabled', 'WhatsApp automation is disabled. Enable it in Settings before sending a test message.');
    }
    if (!cfg.sendEnabled) {
      throw new WhatsAppServiceError(503, 'env_send_disabled', 'Server sending is disabled (WHATSAPP_SEND_ENABLED is not set to "true").');
    }
    const n8nCheck = isAllowlistedHttpsUrl(cfg.n8nInvoiceUrl, cfg.n8nAllowedHosts);
    if (!n8nCheck.ok) {
      throw new WhatsAppServiceError(503, 'invalid_n8n_url', 'N8N_INVOICE_URL is missing or its host is not listed in N8N_ALLOWED_HOSTS.');
    }
    if (!cfg.n8nInvoiceKey) {
      throw new WhatsAppServiceError(503, 'missing_n8n_key', 'N8N_INVOICE_KEY is not configured on the server.');
    }

    const payload = {
      event: 'whatsapp.test',
      mode: settings.mode,
      test_id: testRef,
      whatsapp_number: e164,
      message: (params.message || 'Silverdesk WhatsApp integration connectivity test.').trim().slice(0, 240),
      requested_by: (params.actorName || 'Owner').slice(0, 80),
      sent_at: nowIso,
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), cfg.requestTimeoutMs);
    let response: Response;
    try {
      response = await this.fetchImpl(n8nCheck.url!.toString(), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Dashboard-Key': cfg.n8nInvoiceKey,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      const code = err instanceof Error && err.name === 'AbortError' ? 'timeout' : 'network_error';
      this.recordConnectionError(params.tenantId, code);
      this.recordHistory({
        tenantId: params.tenantId,
        direction: 'outbound',
        mode: settings.mode,
        event: 'whatsapp.test',
        reference: testRef,
        maskedPhone: maskPhone(e164),
        status: 'unconfirmed',
        errorCode: code,
        reconciliationRequired: true,
        note: RECONCILE_MSG,
        timestamp: nowIso,
      });
      return { ok: false, state: 'unconfirmed', error: `${code}: ${RECONCILE_MSG}` };
    } finally {
      clearTimeout(timer);
    }

    let bodyJson: Record<string, unknown> | null = null;
    try {
      const txt = await response.text();
      bodyJson = txt ? (JSON.parse(txt) as Record<string, unknown>) : null;
    } catch {
      bodyJson = null;
    }

    if (response.ok) {
      const state = typeof bodyJson?.state === 'string' ? bodyJson.state : '';
      const msgId = typeof bodyJson?.message_id === 'string' ? bodyJson.message_id.trim() : '';
      if (state === 'accepted' && msgId) {
        this.recordConnectionSuccess(params.tenantId, nowIso);
        this.recordHistory({
          tenantId: params.tenantId,
          direction: 'outbound',
          mode: settings.mode,
          event: 'whatsapp.test',
          reference: testRef,
          maskedPhone: maskPhone(e164),
          status: 'accepted',
          errorCode: null,
          reconciliationRequired: false,
          timestamp: nowIso,
        });
        return { ok: true, state: 'accepted', messageId: msgId };
      }
      const errCode = state === 'rejected' ? 'provider_rejected' : 'unconfirmed_response';
      this.recordConnectionError(params.tenantId, errCode);
      this.recordHistory({
        tenantId: params.tenantId,
        direction: 'outbound',
        mode: settings.mode,
        event: 'whatsapp.test',
        reference: testRef,
        maskedPhone: maskPhone(e164),
        status: state === 'rejected' ? 'rejected' : 'unconfirmed',
        errorCode: errCode,
        reconciliationRequired: state !== 'rejected',
        note: state !== 'rejected' ? RECONCILE_MSG : undefined,
        timestamp: nowIso,
      });
      return {
        ok: false,
        state: state === 'rejected' ? 'rejected' : 'unconfirmed',
        error: state === 'rejected' ? 'Test message rejected by webhook.' : `Unconfirmed response (${errCode}). ${RECONCILE_MSG}`,
      };
    }

    const httpCode = `http_${response.status}`;
    const isReconcile = response.status === 409 || response.status >= 500;
    const statusStr = response.status === 409 ? 'duplicate_attempt' : response.status >= 500 ? 'unconfirmed' : 'rejected';
    this.recordConnectionError(params.tenantId, httpCode);
    this.recordHistory({
      tenantId: params.tenantId,
      direction: 'outbound',
      mode: settings.mode,
      event: 'whatsapp.test',
      reference: testRef,
      maskedPhone: maskPhone(e164),
      status: statusStr,
      errorCode: httpCode,
      reconciliationRequired: isReconcile,
      note: isReconcile ? RECONCILE_MSG : undefined,
      timestamp: nowIso,
    });
    return {
      ok: false,
      state: statusStr,
      error: isReconcile ? `Webhook returned HTTP ${response.status}. ${RECONCILE_MSG}` : `Webhook rejected test request (HTTP ${response.status}).`,
    };
  }

  private consentKey(tenantId: string, customerId: string) {
    return `${tenantId}::${customerId}`;
  }
  private suppressionKey(tenantId: string, mode: WhatsAppMode, e164: string) {
    return `${tenantId}::${mode}::${e164}`;
  }
  private jobKey(tenantId: string, env: WhatsAppMode, invoiceId: string) {
    return `${tenantId}::${env}::${invoiceId}`;
  }
  private mediaKey(tenantId: string, env: WhatsAppMode, invoiceId: string) {
    return `${tenantId}::${env}::${invoiceId}`;
  }
  private inboundKey(tenantId: string, mode: WhatsAppMode, messageId: string) {
    return `${tenantId}::${mode}::whatsapp.inbound::${messageId}`;
  }
  private receiptKey(tenantId: string, mode: WhatsAppMode, messageId: string, status: WhatsAppDeliveryStatus, timestamp: number) {
    return `${tenantId}::${mode}::whatsapp.status::${messageId}::${status}::${timestamp}`;
  }

  // ===== Server-controlled Consent, Session, Rate, Order, Staff Controls =====

  setCustomerConsent(input: {
    tenantId: string;
    customerId: string;
    whatsappNumber: string;
    phoneVerified: boolean;
    whatsappOptIn: boolean;
    optedOut?: boolean;
    authorized?: boolean;
    botPaused?: boolean;
    botPausedReason?: string;
  }): CustomerConsentRecord {
    const e164 = normalizeWhatsappNumber(input.whatsappNumber);
    if (!e164) throw new WhatsAppServiceError(400, 'invalid_phone', 'Valid E.164 WhatsApp number required.');
    const nowIso = new Date(this.now()).toISOString();
    const optedOut = Boolean(input.optedOut);
    const rec: CustomerConsentRecord = {
      tenantId: input.tenantId,
      customerId: input.customerId,
      whatsappNumber: e164,
      phoneVerified: Boolean(input.phoneVerified),
      whatsappOptIn: optedOut ? false : Boolean(input.whatsappOptIn),
      optedOut,
      optedOutAt: optedOut ? nowIso : null,
      authorized: input.authorized !== false,
      botPaused: Boolean(input.botPaused || optedOut),
      botPausedAt: input.botPaused || optedOut ? nowIso : null,
      botPausedReason: input.botPausedReason || (optedOut ? 'opted_out' : ''),
      updatedAt: nowIso,
    };
    this.consents.set(this.consentKey(input.tenantId, input.customerId), rec);
    return { ...rec };
  }

  getCustomerConsent(tenantId: string, customerId: string): CustomerConsentRecord | null {
    const rec = this.consents.get(this.consentKey(tenantId, customerId));
    return rec ? { ...rec } : null;
  }

  /** Create an independent verified customer session (NEVER called from WhatsApp chat!). */
  createVerifiedSession(input: {
    tenantId: string;
    mode: WhatsAppMode;
    customerId: string;
    whatsappNumber: string;
    verificationChannel: VerifiedCustomerSession['verificationChannel'];
    ttlMs?: number;
  }): VerifiedCustomerSession {
    const e164 = normalizeWhatsappNumber(input.whatsappNumber);
    if (!e164) throw new WhatsAppServiceError(400, 'invalid_phone', 'Valid E.164 WhatsApp number required.');
    const nowMs = this.now();
    const ttl = Math.max(1000, input.ttlMs ?? 24 * 60 * 60 * 1000);
    const sess: VerifiedCustomerSession = {
      id: `wsess_${crypto.randomUUID()}`,
      tenantId: input.tenantId,
      mode: input.mode,
      customerId: input.customerId,
      whatsappNumber: e164,
      verificationChannel: input.verificationChannel,
      verifiedAt: new Date(nowMs).toISOString(),
      verifiedUntil: new Date(nowMs + ttl).toISOString(),
      revokedAt: null,
    };
    this.sessions.set(sess.id, sess);
    return { ...sess };
  }

  revokeVerifiedSession(sessionId: string): boolean {
    const sess = this.sessions.get(sessionId);
    if (!sess) return false;
    sess.revokedAt = new Date(this.now()).toISOString();
    return true;
  }

  setApprovedSilverRate(input: {
    tenantId: string;
    purity: string;
    ratePaisePerGram: number;
    approved: boolean;
    asOf?: string;
  }): ApprovedSilverRate {
    if (!Number.isInteger(input.ratePaisePerGram) || input.ratePaisePerGram <= 0) {
      throw new WhatsAppServiceError(400, 'invalid_rate', 'Rate must be a positive integer in paise per gram.');
    }
    const rec: ApprovedSilverRate = {
      tenantId: input.tenantId,
      purity: String(input.purity).trim(),
      ratePaisePerGram: input.ratePaisePerGram,
      approved: Boolean(input.approved),
      asOf: input.asOf || new Date(this.now()).toISOString(),
    };
    const list = this.approvedRates.get(input.tenantId) ?? [];
    list.push(rec);
    this.approvedRates.set(input.tenantId, list);
    return { ...rec };
  }

  getLatestApprovedRate(tenantId: string): ApprovedSilverRate | null {
    const list = (this.approvedRates.get(tenantId) ?? [])
      .filter((r) => r.approved)
      .sort((a, b) => (a.asOf < b.asOf ? 1 : -1));
    return list[0] ? { ...list[0] } : null;
  }

  setCustomerOrderStatus(input: {
    tenantId: string;
    mode: WhatsAppMode;
    customerId: string;
    orderRef: string;
    status: OrderStatus;
    updatedAt?: string;
  }): CustomerOrderRecord {
    const rec: CustomerOrderRecord = {
      tenantId: input.tenantId,
      mode: input.mode,
      customerId: input.customerId,
      orderRef: input.orderRef,
      status: input.status,
      updatedAt: input.updatedAt || new Date(this.now()).toISOString(),
    };
    const key = `${input.tenantId}::${input.mode}::${input.customerId}`;
    const list = this.orders.get(key) ?? [];
    list.push(rec);
    this.orders.set(key, list);
    return { ...rec };
  }

  setInvoicePdfMediaId(tenantId: string, env: WhatsAppMode, invoiceId: string, mediaId: string) {
    this.pdfMediaIds.set(this.mediaKey(tenantId, env, invoiceId), mediaId);
  }

  resumeBotForContact(tenantId: string, mode: WhatsAppMode, whatsappNumber: string, customerId?: string) {
    const e164 = normalizeWhatsappNumber(whatsappNumber);
    const nowIso = new Date(this.now()).toISOString();
    if (e164) {
      const sup = this.suppressions.get(this.suppressionKey(tenantId, mode, e164));
      if (sup && !sup.optedOut) {
        sup.botPaused = false;
        sup.pauseReason = '';
        sup.updatedAt = nowIso;
      }
    }
    if (customerId) {
      const c = this.consents.get(this.consentKey(tenantId, customerId));
      if (c && !c.optedOut) {
        c.botPaused = false;
        c.botPausedAt = null;
        c.botPausedReason = '';
        c.updatedAt = nowIso;
      }
    }
  }

  listStaffTasks(tenantId: string, mode?: WhatsAppMode): StaffTaskRecord[] {
    return this.staffTasks
      .filter((t) => t.tenantId === tenantId && (!mode || t.mode === mode))
      .map((t) => ({ ...t }));
  }

  listDispatchJobs(tenantId: string, env?: WhatsAppMode): DispatchJobRecord[] {
    return [...this.dispatchJobs.values()]
      .filter((j) => j.tenantId === tenantId && (!env || j.environment === env))
      .map((j) => ({ ...j }));
  }

  getDispatchJob(tenantId: string, env: WhatsAppMode, invoiceId: string): DispatchJobRecord | null {
    const j = this.dispatchJobs.get(this.jobKey(tenantId, env, invoiceId));
    return j ? { ...j } : null;
  }

  listStatusReceipts(tenantId: string, mode?: WhatsAppMode, messageId?: string): StatusReceiptRecord[] {
    return [...this.statusReceipts.values()]
      .filter((r) => r.tenantId === tenantId && (!mode || r.mode === mode) && (!messageId || r.messageId === messageId))
      .map((r) => ({ ...r }));
  }

  resolveTenantMapping(phoneNumberId: string, requestedMode: WhatsAppMode): PhoneTenantMapping {
    const cfg = this.getConfig();
    const mapping = cfg.phoneTenantMap[phoneNumberId];
    if (!mapping || mapping.active === false) {
      throw new WhatsAppServiceError(403, 'unknown_phone_number_id', 'Unrecognized WhatsApp Business phone number.');
    }
    if (mapping.mode !== requestedMode) {
      throw new WhatsAppServiceError(403, 'mode_mismatch', 'Webhook mode does not match server phone mapping.');
    }
    return mapping;
  }

  private async createStaffTask(input: {
    tenantId: string;
    mode: WhatsAppMode;
    customerId: string | null;
    whatsappNumber: string;
    sourceMessageId: string | null;
    reason: 'human_handoff' | 'invoice_review';
    invoiceId?: string | null;
    notes?: string;
  }): Promise<StaffTaskRecord> {
    const task: StaffTaskRecord = {
      id: `wtask_${crypto.randomUUID()}`,
      tenantId: input.tenantId,
      mode: input.mode,
      customerId: input.customerId,
      whatsappNumber: input.whatsappNumber,
      sourceMessageId: input.sourceMessageId,
      reason: input.reason,
      invoiceId: input.invoiceId ?? null,
      notes: input.notes ?? '',
      status: 'open',
      createdAt: new Date(this.now()).toISOString(),
      resolvedAt: null,
    };
    if (this.onPersistTask) {
      await this.onPersistTask(task);
    }
    this.staffTasks.push(task);
    return task;
  }

  // ===== Outbound Invoice Finalization Job & Dispatch =====

  /**
   * Create a durable send job ONLY after a committed invoice finalization.
   * Uniquely keyed by (tenantId, invoiceId, environment).
   */
  async enqueueInvoiceFinalizationJob(params: {
    tenantId: string;
    invoiceId: string;
    environment?: WhatsAppMode;
  }): Promise<{ job: DispatchJobRecord; created: boolean; duplicate: boolean }> {
    const cfg = this.getConfig();
    const env = params.environment ?? cfg.defaultMode;
    if (!INVOICE_ID_PATTERN.test(params.invoiceId)) {
      throw new WhatsAppServiceError(400, 'invalid_invoice_id', 'invoice_id must contain only letters, digits, underscore, or hyphen.');
    }

    const key = this.jobKey(params.tenantId, env, params.invoiceId);
    const existing = this.dispatchJobs.get(key);
    if (existing) {
      this.log('info', 'whatsapp.job.duplicate_key', {
        tenantId: params.tenantId,
        environment: env,
        invoiceId: params.invoiceId,
        status: existing.status,
      });
      return { job: { ...existing }, created: false, duplicate: true };
    }

    const ws = this.getWorkspace(params.tenantId);
    if (!ws) throw new WhatsAppServiceError(404, 'tenant_not_found', 'Workspace not found.');
    const tx = ws.transactions.find((t) => t.id === params.invoiceId);
    if (!tx) throw new WhatsAppServiceError(404, 'invoice_not_found', 'Committed invoice not found.');
    if (tx.type !== 'jewellery_sale' || tx.isReversal) {
      throw new WhatsAppServiceError(400, 'not_finalized_sale', 'Only committed finalized sales invoices create WhatsApp dispatch jobs.');
    }
    const party = ws.customers.find((c) => c.id === tx.partyId);
    if (!party) throw new WhatsAppServiceError(404, 'customer_not_found', 'Invoice customer not found.');

    const nowIso = new Date(this.now()).toISOString();
    const payCheck = computeInvoicePaymentSummary(ws.transactions, tx);
    const consent = this.getCustomerConsent(params.tenantId, party.id);
    const phoneSup = consent ? this.suppressions.get(this.suppressionKey(params.tenantId, env, consent.whatsappNumber)) : undefined;
    const optedOut = Boolean(consent?.optedOut || phoneSup?.optedOut);

    const settings = this.getSettings(params.tenantId);
    const activeSendEnabled = cfg.sendEnabled && settings.automationEnabled && settings.autoInvoiceSending;
    let initialStatus: WhatsAppJobStatus = activeSendEnabled ? 'pending' : 'preview';
    let reviewReason = '';

    if (!payCheck.eligible) {
      initialStatus = 'needs_staff_review';
      reviewReason = payCheck.reason;
    } else if (optedOut) {
      initialStatus = 'cancelled';
      reviewReason = 'customer_opted_out';
    } else if (!consent || !consent.phoneVerified || !consent.whatsappOptIn || !consent.authorized) {
      initialStatus = 'needs_staff_review';
      reviewReason = !consent
        ? 'missing_whatsapp_consent'
        : !consent.phoneVerified
        ? 'phone_not_verified'
        : !consent.authorized
        ? 'customer_not_authorized'
        : 'no_whatsapp_opt_in';
    }

    const job: DispatchJobRecord = {
      id: `wjob_${crypto.randomUUID()}`,
      tenantId: params.tenantId,
      invoiceId: tx.id,
      invoiceNumber: tx.reference,
      environment: env,
      customerId: party.id,
      customerName: tx.partySnapshot?.name || party.name,
      whatsappNumber: consent?.whatsappNumber ?? null,
      phoneVerified: Boolean(consent?.phoneVerified),
      whatsappOptIn: Boolean(consent?.whatsappOptIn && !optedOut),
      currency: 'INR',
      totalPaise: payCheck.totalPaise,
      paidPaise: payCheck.paidPaise,
      duePaise: payCheck.duePaise,
      pdfSha256: null,
      pdfExpiresAt: null,
      status: initialStatus,
      deliveryStatus: null,
      deliveryStatusAt: null,
      deliveryErrorCode: null,
      providerMessageId: null,
      reconciliationRequired: false,
      reconciliationNote: '',
      staffReviewReason: reviewReason,
      lastHttpStatus: null,
      lastErrorCode: null,
      attempts: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    this.dispatchJobs.set(key, job);

    if (initialStatus === 'needs_staff_review') {
      await this.createStaffTask({
        tenantId: params.tenantId,
        mode: env,
        customerId: party.id,
        whatsappNumber: consent?.whatsappNumber || '',
        sourceMessageId: null,
        reason: 'invoice_review',
        invoiceId: tx.id,
        notes: `Review required: ${reviewReason}`,
      });
    }

    this.log('info', 'whatsapp.job.enqueued', {
      tenantId: params.tenantId,
      environment: env,
      invoiceId: tx.id,
      status: job.status,
      reviewReason: reviewReason || undefined,
    });

    return { job: { ...job }, created: true, duplicate: false };
  }

  /**
   * Dispatch a durable invoice send job with full dispatch-time checks,
   * signed 30-min HTTPS PDF URL, exact JSON keys, and safe response classification.
   */
  async dispatchInvoiceJob(params: {
    tenantId: string;
    invoiceId: string;
    environment?: WhatsAppMode;
  }): Promise<{ job: DispatchJobRecord; payload?: OutboundInvoicePayload; skippedReason?: string }> {
    const cfg = this.getConfig();
    const env = params.environment ?? cfg.defaultMode;
    const key = this.jobKey(params.tenantId, env, params.invoiceId);
    const job = this.dispatchJobs.get(key);
    if (!job) {
      throw new WhatsAppServiceError(404, 'job_not_found', 'Dispatch job not found.');
    }

    const nowIso = new Date(this.now()).toISOString();

    // Never blindly resend after accepted, duplicate_attempt, unconfirmed, or cancelled!
    if (
      job.status === 'accepted' ||
      job.status === 'duplicate_attempt' ||
      job.status === 'unconfirmed' ||
      job.reconciliationRequired
    ) {
      job.updatedAt = nowIso;
      this.log('warn', 'whatsapp.dispatch.blocked_reconcile', {
        tenantId: job.tenantId,
        environment: env,
        invoiceId: job.invoiceId,
        status: job.status,
      });
      return {
        job: { ...job },
        skippedReason: job.reconciliationRequired ? RECONCILE_MSG : `Job already in terminal/locked state: ${job.status}`,
      };
    }

    if (job.status === 'cancelled') {
      return { job: { ...job }, skippedReason: 'Job cancelled due to opt-out.' };
    }

    const ws = this.getWorkspace(job.tenantId);
    const tx = ws?.transactions.find((t) => t.id === job.invoiceId);
    if (!ws || !tx) {
      job.status = 'needs_staff_review';
      job.staffReviewReason = 'invoice_missing';
      job.updatedAt = nowIso;
      return { job: { ...job }, skippedReason: 'invoice_missing' };
    }

    // Re-check current invoice financials & ambiguity AT DISPATCH TIME
    const payCheck = computeInvoicePaymentSummary(ws.transactions, tx);
    job.totalPaise = payCheck.totalPaise;
    job.paidPaise = payCheck.paidPaise;
    job.duePaise = payCheck.duePaise;
    if (!payCheck.eligible) {
      job.status = 'needs_staff_review';
      job.staffReviewReason = payCheck.reason;
      job.updatedAt = nowIso;
      await this.createStaffTask({
        tenantId: job.tenantId,
        mode: env,
        customerId: job.customerId,
        whatsappNumber: job.whatsappNumber || '',
        sourceMessageId: null,
        reason: 'invoice_review',
        invoiceId: job.invoiceId,
        notes: `Dispatch check flagged: ${payCheck.reason}`,
      });
      return { job: { ...job }, skippedReason: payCheck.reason };
    }

    // Re-check current consent, opt-outs, and verified registered recipient AT DISPATCH TIME
    const consent = this.getCustomerConsent(job.tenantId, job.customerId);
    const phoneSup = consent ? this.suppressions.get(this.suppressionKey(job.tenantId, env, consent.whatsappNumber)) : undefined;
    const optedOut = Boolean(consent?.optedOut || phoneSup?.optedOut);
    if (optedOut) {
      job.status = 'cancelled';
      job.whatsappOptIn = false;
      job.staffReviewReason = 'customer_opted_out';
      job.updatedAt = nowIso;
      return { job: { ...job }, skippedReason: 'customer_opted_out' };
    }
    if (!consent || !consent.phoneVerified || !consent.whatsappOptIn || !consent.authorized) {
      job.status = 'needs_staff_review';
      job.phoneVerified = Boolean(consent?.phoneVerified);
      job.whatsappOptIn = Boolean(consent?.whatsappOptIn);
      job.staffReviewReason = 'consent_or_verification_missing';
      job.updatedAt = nowIso;
      return { job: { ...job }, skippedReason: 'consent_or_verification_missing' };
    }

    job.whatsappNumber = consent.whatsappNumber;
    job.phoneVerified = consent.phoneVerified;
    job.whatsappOptIn = consent.whatsappOptIn;

    // Generate & verify correct server-side PDF for this exact invoice
    const { buffer: pdfBuffer, sha256 } = generateInvoicePdfBuffer(tx);
    if (pdfBuffer.length < 100 || !pdfBuffer.subarray(0, 5).toString('ascii').startsWith('%PDF-')) {
      job.status = 'needs_staff_review';
      job.staffReviewReason = 'pdf_generation_failed';
      job.updatedAt = nowIso;
      return { job: { ...job }, skippedReason: 'pdf_generation_failed' };
    }
    job.pdfSha256 = sha256;

    // Keep sending disabled by default -> mark preview and never contact external webhook!
    const settings = this.getSettings(job.tenantId);
    if (!cfg.sendEnabled || !settings.automationEnabled || !settings.autoInvoiceSending) {
      job.status = 'preview';
      job.updatedAt = nowIso;
      this.log('info', 'whatsapp.dispatch.preview', {
        tenantId: job.tenantId,
        environment: env,
        invoiceId: job.invoiceId,
        status: 'preview',
      });
      return {
        job: { ...job },
        skippedReason: !cfg.sendEnabled
          ? 'sending_disabled_preview'
          : !settings.automationEnabled
          ? 'automation_disabled_preview'
          : 'auto_invoice_sending_disabled_preview',
      };
    }

    // Validate outbound n8n URL & secret before sending
    const n8nCheck = isAllowlistedHttpsUrl(cfg.n8nInvoiceUrl, cfg.n8nAllowedHosts);
    if (!n8nCheck.ok || !cfg.n8nInvoiceKey) {
      job.status = 'needs_staff_review';
      job.staffReviewReason = !n8nCheck.ok ? 'invalid_n8n_url' : 'missing_n8n_key';
      job.updatedAt = nowIso;
      return { job: { ...job }, skippedReason: job.staffReviewReason };
    }

    // Generate 30-minute signed HTTPS PDF URL on an allowlisted host
    const versionHash = computeInvoiceVersionHash(tx);
    const signed = createSignedInvoicePdfUrl({
      tenantId: job.tenantId,
      mode: env,
      invoiceId: job.invoiceId,
      pdfSha256: versionHash,
      signingSecret: cfg.pdfSigningSecret,
      baseUrl: cfg.pdfBaseUrl,
      allowedHosts: cfg.pdfAllowedHosts,
      nowMs: this.now(),
      ttlSeconds: PDF_URL_TTL_SECONDS,
    });
    if (!signed.ok) {
      job.status = 'needs_staff_review';
      job.staffReviewReason = 'pdf_url_signing_failed';
      job.updatedAt = nowIso;
      return { job: { ...job }, skippedReason: signed.error };
    }

    job.pdfExpiresAt = signed.pdfExpiresAt;

    const payload: OutboundInvoicePayload = {
      event: 'invoice.finalized',
      invoice_id: job.invoiceId,
      invoice_number: job.invoiceNumber,
      customer_name: job.customerName,
      whatsapp_number: consent.whatsappNumber,
      phone_verified: consent.phoneVerified === true,
      whatsapp_opt_in: consent.whatsappOptIn === true,
      currency: 'INR',
      total_paise: job.totalPaise,
      paid_paise: job.paidPaise,
      due_paise: job.duePaise,
      pdf_url: signed.pdfUrl,
      pdf_expires_at: signed.pdfExpiresAt,
    };

    job.attempts += 1;
    job.updatedAt = new Date(this.now()).toISOString();

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), cfg.requestTimeoutMs);
    let response: Response;
    try {
      response = await this.fetchImpl(n8nCheck.url!.toString(), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Dashboard-Key': cfg.n8nInvoiceKey,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      job.status = 'unconfirmed';
      job.reconciliationRequired = true;
      job.reconciliationNote = RECONCILE_MSG;
      job.lastErrorCode = err instanceof Error && err.name === 'AbortError' ? 'timeout' : 'network_error';
      job.updatedAt = new Date(this.now()).toISOString();
      this.log('warn', 'whatsapp.dispatch.unconfirmed', {
        tenantId: job.tenantId,
        environment: env,
        invoiceId: job.invoiceId,
        errorCode: job.lastErrorCode,
      });
      return { job: { ...job }, payload };
    } finally {
      clearTimeout(timer);
    }

    job.lastHttpStatus = response.status;
    let bodyJson: Record<string, unknown> | null = null;
    try {
      const txt = await response.text();
      bodyJson = txt ? (JSON.parse(txt) as Record<string, unknown>) : null;
    } catch {
      bodyJson = null;
    }

    if (response.status === 409) {
      job.status = 'duplicate_attempt';
      job.reconciliationRequired = true;
      job.reconciliationNote = RECONCILE_MSG;
      job.lastErrorCode = 'http_409';
    } else if (response.status === 502 || response.status >= 500) {
      job.status = 'unconfirmed';
      job.reconciliationRequired = true;
      job.reconciliationNote = RECONCILE_MSG;
      job.lastErrorCode = `http_${response.status}`;
    } else if (response.status >= 400 && response.status < 500) {
      job.status = 'rejected';
      job.lastErrorCode =
        typeof bodyJson?.error_code === 'string' ? bodyJson.error_code.slice(0, 80) : `http_${response.status}`;
    } else if (response.ok) {
      const state = typeof bodyJson?.state === 'string' ? bodyJson.state : '';
      const msgId = typeof bodyJson?.message_id === 'string' ? bodyJson.message_id.trim() : '';
      if (state === 'accepted' && msgId.length > 0) {
        job.status = 'accepted';
        job.providerMessageId = msgId;
        job.reconciliationRequired = false;
        job.reconciliationNote = '';
        job.lastErrorCode = null;
        // Immediately reconcile any orphan delivery receipts that arrived before the send response!
        this.reconcileOrphanReceipts(job);
      } else if (state === 'rejected') {
        job.status = 'rejected';
        job.lastErrorCode = typeof bodyJson?.error_code === 'string' ? bodyJson.error_code.slice(0, 80) : 'provider_rejected';
      } else if (state === 'duplicate' || state === 'duplicate_attempt') {
        job.status = 'duplicate_attempt';
        job.reconciliationRequired = true;
        job.reconciliationNote = RECONCILE_MSG;
        job.lastErrorCode = 'provider_duplicate';
      } else {
        job.status = 'unconfirmed';
        job.reconciliationRequired = true;
        job.reconciliationNote = RECONCILE_MSG;
        job.lastErrorCode = !msgId && state === 'accepted' ? 'missing_message_id' : 'uncertain_response';
      }
    } else {
      job.status = 'unconfirmed';
      job.reconciliationRequired = true;
      job.reconciliationNote = RECONCILE_MSG;
      job.lastErrorCode = `http_${response.status}`;
    }

    job.updatedAt = new Date(this.now()).toISOString();
    if (job.status === 'accepted') {
      this.recordConnectionSuccess(job.tenantId, job.updatedAt);
    } else if (job.status === 'unconfirmed' || job.status === 'rejected' || job.status === 'duplicate_attempt') {
      this.recordConnectionError(job.tenantId, job.lastErrorCode || job.status);
    }
    this.recordHistory({
      tenantId: job.tenantId,
      direction: 'outbound',
      mode: env,
      event: 'invoice.finalized',
      reference: job.invoiceNumber,
      maskedPhone: maskPhone(consent.whatsappNumber),
      status: job.status,
      errorCode: job.lastErrorCode,
      reconciliationRequired: job.reconciliationRequired,
      timestamp: job.updatedAt,
    });
    this.log('info', 'whatsapp.dispatch.completed', {
      tenantId: job.tenantId,
      environment: env,
      invoiceId: job.invoiceId,
      status: job.status,
      httpStatus: job.lastHttpStatus,
      reconciliationRequired: job.reconciliationRequired,
    });
    return { job: { ...job }, payload };
  }

  private applyStatusToJob(job: DispatchJobRecord, status: WhatsAppDeliveryStatus, timestampSec: number, errorCode: string | null) {
    const curRank = job.deliveryStatus ? STATUS_RANK[job.deliveryStatus] : -1;
    const newRank = STATUS_RANK[status];
    // Never regress later states (sent < delivered < read).
    // 'failed' may only replace unset/pending/sent (curRank < 2), never delivered or read!
    const shouldAdvance =
      (status === 'failed' && curRank < STATUS_RANK.delivered) ||
      (status !== 'failed' && newRank > curRank);
    if (shouldAdvance) {
      job.deliveryStatus = status;
      job.deliveryStatusAt = new Date(timestampSec * 1000).toISOString();
      if (status === 'failed') job.deliveryErrorCode = errorCode;
      job.updatedAt = new Date(this.now()).toISOString();
    }
  }

  private reconcileOrphanReceipts(job: DispatchJobRecord) {
    if (!job.providerMessageId) return;
    const orphans = [...this.statusReceipts.values()]
      .filter(
        (r) =>
          !r.reconciled &&
          r.tenantId === job.tenantId &&
          r.mode === job.environment &&
          r.messageId === job.providerMessageId
      )
      .sort((a, b) => (a.timestamp !== b.timestamp ? a.timestamp - b.timestamp : STATUS_RANK[a.status] - STATUS_RANK[b.status]));

    for (const r of orphans) {
      this.applyStatusToJob(job, r.status, r.timestamp, r.errorCode);
      r.dispatchJobId = job.id;
      r.reconciled = true;
    }
  }

  // ===== Inbound Webhook Processor (POST /api/whatsapp/events) =====

  async processWebhookEvent(rawBody: unknown): Promise<InboundResponsePayload | StatusResponsePayload> {
    const parsed = whatsappEventSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new WhatsAppServiceError(400, 'invalid_payload', 'Invalid WhatsApp event payload.');
    }
    const event = parsed.data;
    const mapping = this.resolveTenantMapping(event.phone_number_id, event.mode);

    if (event.event === 'whatsapp.inbound') {
      return this.handleInboundEvent(mapping.tenantId, event);
    }
    return this.handleStatusEvent(mapping.tenantId, event);
  }

  private findAuthorizedMatchingCustomers(tenantId: string, normalizedFrom: string): Customer[] {
    const ws = this.getWorkspace(tenantId);
    if (!ws) return [];
    const matches: Customer[] = [];
    for (const cust of ws.customers) {
      const consent = this.consents.get(this.consentKey(tenantId, cust.id));
      if (consent) {
        if (consent.whatsappNumber === normalizedFrom) matches.push(cust);
      } else {
        // Fallback read-only check on registered customer mobile ONLY for ambiguity detection
        const custNorm = normalizeWhatsappNumber(cust.mobile);
        if (custNorm && custNorm === normalizedFrom) matches.push(cust);
      }
    }
    return matches;
  }

  private getActiveVerifiedSession(
    tenantId: string,
    mode: WhatsAppMode,
    customerId: string,
    normalizedFrom: string,
    nowMs: number
  ): VerifiedCustomerSession | null {
    let best: VerifiedCustomerSession | null = null;
    for (const s of this.sessions.values()) {
      if (
        s.tenantId === tenantId &&
        s.mode === mode &&
        s.customerId === customerId &&
        s.whatsappNumber === normalizedFrom &&
        !s.revokedAt
      ) {
        const expMs = Date.parse(s.verifiedUntil);
        if (Number.isFinite(expMs) && expMs > nowMs) {
          if (!best || expMs > Date.parse(best.verifiedUntil)) {
            best = s;
          }
        }
      }
    }
    return best;
  }

  private cancelPendingDispatches(tenantId: string, mode: WhatsAppMode, normalizedFrom: string, customerIds: string[]) {
    const custSet = new Set(customerIds);
    const nowIso = new Date(this.now()).toISOString();
    for (const job of this.dispatchJobs.values()) {
      if (job.tenantId !== tenantId || job.environment !== mode) continue;
      const matches = custSet.has(job.customerId) || (job.whatsappNumber && job.whatsappNumber === normalizedFrom);
      if (!matches) continue;
      if (job.status === 'pending' || job.status === 'preview' || job.status === 'needs_staff_review') {
        job.status = 'cancelled';
        job.whatsappOptIn = false;
        job.staffReviewReason = 'customer_opted_out';
        job.updatedAt = nowIso;
      }
    }
  }

  private async handleInboundEvent(
    tenantId: string,
    event: z.infer<typeof inboundEventSchema>
  ): Promise<InboundResponsePayload> {
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const normalizedFrom = normalizeWhatsappNumber(event.from)!;
    const idemKey = this.inboundKey(tenantId, event.mode, event.message_id);

    // Idempotency replay — NEVER return cached private answers past their permitted expiry!
    const existing = this.inboundLog.get(idemKey);
    if (existing) {
      if (existing.expiresAtMs === null || existing.expiresAtMs > nowMs) {
        return existing.response;
      }
      // Cache expired: purge expired private answer and recompute safely without leaking stale data
      this.inboundLog.delete(idemKey);
    }

    const matchingCustomers = this.findAuthorizedMatchingCustomers(tenantId, normalizedFrom);
    const singleCustomer = matchingCustomers.length === 1 ? matchingCustomers[0] : null;
    const consent = singleCustomer ? this.consents.get(this.consentKey(tenantId, singleCustomer.id)) ?? null : null;
    const supKey = this.suppressionKey(tenantId, event.mode, normalizedFrom);
    const phoneSup = this.suppressions.get(supKey) ?? null;

    // Independent verified session check (EXACTLY ONE authorized customer + verified phone + active session)
    const activeSession =
      singleCustomer && consent && consent.phoneVerified && consent.authorized
        ? this.getActiveVerifiedSession(tenantId, event.mode, singleCustomer.id, normalizedFrom, nowMs)
        : null;

    const isVerified = Boolean(activeSession);
    const isAuthorized = Boolean(activeSession && consent?.authorized);
    const verifiedUntil = isVerified && activeSession ? activeSession.verifiedUntil : null;

    // 1. STOP intent: persist opt-out immediately, cancel pending dispatches, suppress future messages
    if (event.intent === 'stop') {
      this.suppressions.set(supKey, {
        tenantId,
        mode: event.mode,
        whatsappNumber: normalizedFrom,
        optedOut: true,
        botPaused: true,
        pauseReason: 'opted_out',
        sourceMessageId: event.message_id,
        updatedAt: nowIso,
      });
      const affectedIds: string[] = [];
      for (const c of matchingCustomers) {
        affectedIds.push(c.id);
        const cur = this.consents.get(this.consentKey(tenantId, c.id));
        if (cur) {
          cur.optedOut = true;
          cur.optedOutAt = nowIso;
          cur.whatsappOptIn = false;
          cur.botPaused = true;
          cur.botPausedAt = nowIso;
          cur.botPausedReason = 'opted_out';
          cur.updatedAt = nowIso;
        }
      }
      this.cancelPendingDispatches(tenantId, event.mode, normalizedFrom, affectedIds);

      const response: InboundResponsePayload = {
        ok: true,
        phone_number_id: String(event.phone_number_id),
        message_id: String(event.message_id),
        from: String(event.from),
        intent: event.intent,
        bot_paused: true,
        verified: isVerified,
        authorized: isAuthorized,
        verified_until: verifiedUntil,
        data: { opted_out: true },
      };
      this.inboundLog.set(idemKey, {
        key: idemKey,
        response,
        expiresAtMs: verifiedUntil ? Date.parse(verifiedUntil) : nowMs + 5 * 60_000,
        createdAtMs: nowMs,
      });
      this.recordConnectionSuccess(tenantId, nowIso);
      this.recordHistory({
        tenantId,
        direction: 'inbound',
        mode: event.mode,
        event: 'whatsapp.inbound:stop',
        reference: event.message_id,
        maskedPhone: maskPhone(normalizedFrom),
        status: 'opted_out',
        errorCode: null,
        reconciliationRequired: false,
        timestamp: nowIso,
      });
      this.log('info', 'whatsapp.inbound.stop', {
        tenantId,
        mode: event.mode,
        messageId: event.message_id,
        optedOut: true,
      });
      return response;
    }

    const isPausedOrOptedOut = Boolean(phoneSup?.optedOut || phoneSup?.botPaused || consent?.optedOut || consent?.botPaused);

    // 2. HUMAN intent: create staff task, mark handoff_queued ONLY after success, pause bot replies
    if (event.intent === 'human') {
      let handoffQueued = false;
      try {
        await this.createStaffTask({
          tenantId,
          mode: event.mode,
          customerId: singleCustomer?.id ?? null,
          whatsappNumber: normalizedFrom,
          sourceMessageId: event.message_id,
          reason: 'human_handoff',
          notes: 'Customer requested human assistance via WhatsApp.',
        });
        handoffQueued = true;
      } catch (err) {
        handoffQueued = false;
        this.log('error', 'whatsapp.handoff.failed', {
          tenantId,
          mode: event.mode,
          messageId: event.message_id,
          error: err instanceof Error ? err.message : 'task_persist_error',
        });
      }

      if (handoffQueued) {
        this.suppressions.set(supKey, {
          tenantId,
          mode: event.mode,
          whatsappNumber: normalizedFrom,
          optedOut: Boolean(phoneSup?.optedOut || consent?.optedOut),
          botPaused: true,
          pauseReason: 'human_handoff',
          sourceMessageId: event.message_id,
          updatedAt: nowIso,
        });
        if (consent) {
          consent.botPaused = true;
          consent.botPausedAt = nowIso;
          consent.botPausedReason = 'human_handoff';
          consent.updatedAt = nowIso;
        }
      }

      const response: InboundResponsePayload = {
        ok: true,
        phone_number_id: String(event.phone_number_id),
        message_id: String(event.message_id),
        from: String(event.from),
        intent: event.intent,
        bot_paused: handoffQueued ? true : isPausedOrOptedOut,
        verified: isVerified,
        authorized: isAuthorized,
        verified_until: verifiedUntil,
        data: { handoff_queued: handoffQueued },
      };
      this.inboundLog.set(idemKey, {
        key: idemKey,
        response,
        expiresAtMs: verifiedUntil ? Date.parse(verifiedUntil) : nowMs + 5 * 60_000,
        createdAtMs: nowMs,
      });
      this.recordConnectionSuccess(tenantId, nowIso);
      this.recordHistory({
        tenantId,
        direction: 'inbound',
        mode: event.mode,
        event: 'whatsapp.inbound:human',
        reference: event.message_id,
        maskedPhone: maskPhone(normalizedFrom),
        status: handoffQueued ? 'handoff_queued' : 'handoff_failed',
        errorCode: handoffQueued ? null : 'task_persist_error',
        reconciliationRequired: false,
        timestamp: nowIso,
      });
      return response;
    }

    // 3. Paused or opted-out contact -> always return bot_paused: true with empty data
    if (isPausedOrOptedOut) {
      const response: InboundResponsePayload = {
        ok: true,
        phone_number_id: String(event.phone_number_id),
        message_id: String(event.message_id),
        from: String(event.from),
        intent: event.intent,
        bot_paused: true,
        verified: isVerified,
        authorized: isAuthorized,
        verified_until: verifiedUntil,
        data: {},
      };
      this.inboundLog.set(idemKey, {
        key: idemKey,
        response,
        expiresAtMs: nowMs + 60_000,
        createdAtMs: nowMs,
      });
      this.recordConnectionSuccess(tenantId, nowIso);
      this.recordHistory({
        tenantId,
        direction: 'inbound',
        mode: event.mode,
        event: `whatsapp.inbound:${event.intent}`,
        reference: event.message_id,
        maskedPhone: maskPhone(normalizedFrom),
        status: 'paused',
        errorCode: null,
        reconciliationRequired: false,
        timestamp: nowIso,
      });
      return response;
    }

    // 3b. When automation or automatic customer reply is disabled in Settings, never send automated replies!
    const runtime = this.getSettings(tenantId);
    if (!runtime.automationEnabled || !runtime.autoCustomerReply) {
      const response: InboundResponsePayload = {
        ok: true,
        phone_number_id: String(event.phone_number_id),
        message_id: String(event.message_id),
        from: String(event.from),
        intent: event.intent,
        bot_paused: true,
        verified: isVerified,
        authorized: isAuthorized,
        verified_until: verifiedUntil,
        data: {},
      };
      this.recordConnectionSuccess(tenantId, nowIso);
      this.recordHistory({
        tenantId,
        direction: 'inbound',
        mode: event.mode,
        event: `whatsapp.inbound:${event.intent}`,
        reference: event.message_id,
        maskedPhone: maskPhone(normalizedFrom),
        status: 'auto_reply_disabled',
        errorCode: null,
        reconciliationRequired: false,
        timestamp: nowIso,
      });
      return response;
    }

    // 4. Intent-specific data (strict field allowlist, zero cross-tenant or unverified leaks)
    let data: Record<string, unknown> = {};
    let cacheExpiresAtMs: number | null = verifiedUntil ? Date.parse(verifiedUntil) : nowMs + 60_000;

    if (event.intent === 'menu' || event.intent === 'thanks' || event.intent === 'other') {
      data = {};
    } else if (event.intent === 'rate') {
      const rate = this.getLatestApprovedRate(tenantId);
      if (rate) {
        data = {
          rate_paise_per_gram: rate.ratePaisePerGram,
          purity: rate.purity,
          as_of: rate.asOf,
        };
      } else {
        data = {};
      }
      // Rates change over time; keep cache very short and never past verification expiry
      cacheExpiresAtMs = Math.min(cacheExpiresAtMs, nowMs + 60_000);
    } else if (isVerified && isAuthorized && singleCustomer) {
      const ws = this.getWorkspace(tenantId)!;
      if (event.intent === 'balance') {
        const bal = computePartyBalance(ws.transactions, singleCustomer.id, {
          asOfDate: getTodayIST(),
          locationScope: 'All locations',
        });
        const totalInr =
          toBigInt(bal.silverAmountPaise) + toBigInt(bal.makingPaise) + toBigInt(bal.piecePaise);
        const clampedDue = totalInr > 0n ? totalInr : 0n;
        const dueSafe = toSafePaiseInt(clampedDue);
        if (dueSafe !== null) {
          data = { due_paise: dueSafe };
        }
      } else if (event.intent === 'invoice') {
        const latestSale = ws.transactions
          .filter((t) => t.partyId === singleCustomer.id && t.type === 'jewellery_sale' && !t.isReversal && !t.reversedByTxId)
          .sort((a, b) => (a.businessDate !== b.businessDate ? (a.businessDate < b.businessDate ? 1 : -1) : b.seqNumber - a.seqNumber))[0];
        if (latestSale) {
          const mediaId = this.pdfMediaIds.get(this.mediaKey(tenantId, event.mode, latestSale.id));
          if (mediaId) {
            data = {
              invoice_number: latestSale.reference,
              pdf_media_id: mediaId,
            };
          } else {
            const cfg = this.getConfig();
            const versionHash = computeInvoiceVersionHash(latestSale);
            const signed = createSignedInvoicePdfUrl({
              tenantId,
              mode: event.mode,
              invoiceId: latestSale.id,
              pdfSha256: versionHash,
              signingSecret: cfg.pdfSigningSecret,
              baseUrl: cfg.pdfBaseUrl,
              allowedHosts: cfg.pdfAllowedHosts,
              nowMs,
              ttlSeconds: PDF_URL_TTL_SECONDS,
            });
            if (signed.ok) {
              data = {
                invoice_number: latestSale.reference,
                pdf_url: signed.pdfUrl,
                pdf_expires_at: signed.pdfExpiresAt,
              };
              cacheExpiresAtMs = Math.min(cacheExpiresAtMs, Date.parse(signed.pdfExpiresAt));
            }
          }
        }
      } else if (event.intent === 'payment') {
        const latestPayment = ws.transactions
          .filter(
            (t) =>
              t.partyId === singleCustomer.id &&
              !t.isReversal &&
              !t.reversedByTxId &&
              toBigInt(t.cashInPaise) > 0n
          )
          .sort((a, b) => (a.businessDate !== b.businessDate ? (a.businessDate < b.businessDate ? 1 : -1) : b.seqNumber - a.seqNumber))[0];
        if (latestPayment) {
          const paidSafe = toSafePaiseInt(toBigInt(latestPayment.cashInPaise));
          if (paidSafe !== null) {
            data = {
              paid_paise: paidSafe,
              paid_on: latestPayment.businessDate,
            };
          }
        }
      } else if (event.intent === 'order') {
        const oList = this.orders.get(`${tenantId}::${event.mode}::${singleCustomer.id}`) ?? [];
        const latestOrder = [...oList].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))[0];
        if (latestOrder) {
          data = { status: latestOrder.status };
        }
      }
    } else {
      // Unverified, expired, missing session, or ambiguous customer match -> safe empty data!
      data = {};
    }

    const response: InboundResponsePayload = {
      ok: true,
      phone_number_id: String(event.phone_number_id),
      message_id: String(event.message_id),
      from: String(event.from),
      intent: event.intent,
      bot_paused: false,
      verified: isVerified,
      authorized: isAuthorized,
      verified_until: verifiedUntil,
      data,
    };

    // Never store private answers past permitted expiry
    this.inboundLog.set(idemKey, {
      key: idemKey,
      response,
      expiresAtMs: cacheExpiresAtMs,
      createdAtMs: nowMs,
    });

    this.recordConnectionSuccess(tenantId, nowIso);
    this.recordHistory({
      tenantId,
      direction: 'inbound',
      mode: event.mode,
      event: `whatsapp.inbound:${event.intent}`,
      reference: event.message_id,
      maskedPhone: maskPhone(normalizedFrom),
      status: isVerified ? 'replied_verified' : 'unverified',
      errorCode: null,
      reconciliationRequired: false,
      timestamp: nowIso,
    });
    this.log('info', 'whatsapp.inbound.processed', {
      tenantId,
      mode: event.mode,
      messageId: event.message_id,
      intent: event.intent,
      verified: isVerified,
      authorized: isAuthorized,
      botPaused: false,
    });
    return response;
  }

  private async handleStatusEvent(
    tenantId: string,
    event: z.infer<typeof statusEventSchema>
  ): Promise<StatusResponsePayload> {
    const rKey = this.receiptKey(tenantId, event.mode, event.message_id, event.status, event.timestamp);
    if (!this.statusReceipts.has(rKey)) {
      let matchedJob: DispatchJobRecord | null = null;
      for (const job of this.dispatchJobs.values()) {
        if (
          job.tenantId === tenantId &&
          job.environment === event.mode &&
          job.providerMessageId === event.message_id
        ) {
          matchedJob = job;
          break;
        }
      }

      const cleanErr = event.error_code ? String(event.error_code).trim().slice(0, 100) : null;
      if (matchedJob) {
        this.applyStatusToJob(matchedJob, event.status, event.timestamp, cleanErr);
      }

      const receipt: StatusReceiptRecord = {
        id: `wrcpt_${crypto.randomUUID()}`,
        tenantId,
        mode: event.mode,
        event: 'whatsapp.status',
        phoneNumberId: event.phone_number_id,
        messageId: event.message_id,
        timestamp: event.timestamp,
        status: event.status,
        errorCode: cleanErr,
        dispatchJobId: matchedJob ? matchedJob.id : null,
        reconciled: Boolean(matchedJob),
        createdAt: new Date(this.now()).toISOString(),
      };
      this.statusReceipts.set(rKey, receipt);

      const recordedAt = new Date(this.now()).toISOString();
      this.recordConnectionSuccess(tenantId, recordedAt);
      this.recordHistory({
        tenantId,
        direction: 'inbound',
        mode: event.mode,
        event: `whatsapp.status:${event.status}`,
        reference: matchedJob?.invoiceNumber || event.message_id,
        maskedPhone: matchedJob?.whatsappNumber ? maskPhone(matchedJob.whatsappNumber) : '—',
        status: event.status,
        errorCode: cleanErr,
        reconciliationRequired: false,
        timestamp: new Date(event.timestamp * 1000).toISOString(),
      });
      this.log('info', 'whatsapp.status.recorded', {
        tenantId,
        mode: event.mode,
        messageId: event.message_id,
        status: event.status,
        reconciled: receipt.reconciled,
      });
    }

    return {
      ok: true,
      phone_number_id: String(event.phone_number_id),
      message_id: String(event.message_id),
    };
  }
}

import type {
  ApprovedDevice,
  CompanyProfile,
  Customer,
  ItemMaster,
  PacketPreset,
  SecuritySettings,
  SessionInfo,
  StaffMember,
  SupabaseConnectionStatus,
  SupabaseSqlScriptsPayload,
  TransactionRecord,
  UserAccount,
  UserPreferences,
  WhatsAppModeType,
  WhatsAppRuntimeSettings,
  WhatsAppSettingsSnapshot,
  WorkspaceState,
} from '../../shared/types.ts';

// Ephemeral in-memory token ONLY for sandboxed iframe fallback (never persisted to localStorage!)
let memorySessionToken: string | null = null;

export function setMemorySessionToken(token: string | null) {
  memorySessionToken = token;
}

export function createIdempotencyKey(prefix = 'op'): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export class ApiError extends Error {
  status: number;
  fieldErrors?: Record<string, string>;
  constructor(message: string, status: number, fieldErrors?: Record<string, string>) {
    super(message);
    this.status = status;
    this.fieldErrors = fieldErrors;
  }
}

async function request<T>(path: string, opts: RequestInit = {}, retries = 0): Promise<T> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'Silverdesk',
    ...(opts.headers as Record<string, string> | undefined),
  };
  if (opts.body && typeof opts.body === 'string') {
    headers['Content-Type'] = 'application/json';
  }
  if (memorySessionToken) {
    headers['Authorization'] = `Bearer ${memorySessionToken}`;
  }

  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      ...opts,
      headers,
      credentials: 'include',
    });
  } catch (err) {
    if (retries > 0) {
      await new Promise((r) => setTimeout(r, 400 * (3 - retries)));
      return request<T>(path, opts, retries - 1);
    }
    throw new ApiError('Network error. Check your connection and try again.', 0);
  }

  let data: any = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }

  if (!res.ok) {
    throw new ApiError(
      data?.error || `Request failed (${res.status}).`,
      res.status,
      data?.fieldErrors
    );
  }
  return data as T;
}

export const api = {
  getSession: () => request<SessionInfo>('/session', {}, 1),
  login: async (email: string, password: string) => {
    const res = await request<{ ok: boolean; mode: string; sessionToken?: string }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    if (res.sessionToken) setMemorySessionToken(res.sessionToken);
    return res;
  },
  enterLocalPreview: async () => {
    const res = await request<{ ok: boolean; mode: string; user: UserAccount; sessionToken?: string }>(
      '/auth/local-preview',
      { method: 'POST' }
    );
    if (res.sessionToken) setMemorySessionToken(res.sessionToken);
    return res;
  },
  logout: async () => {
    const res = await request<{ ok: boolean }>('/auth/logout', { method: 'POST' });
    setMemorySessionToken(null);
    return res;
  },

  getWorkspace: () => request<WorkspaceState>('/workspace', {}, 1),
  getSyncStatus: () =>
    request<{ revision: number; lastSyncAt: string | null; mode: string; projectHost: string | null }>('/sync/status'),

  savePreferences: (input: { pinnedShortcutIds?: string[]; shortcutKeys?: Record<string, string> }) =>
    request<{ preferences: UserPreferences; revision: number }>('/preferences', {
      method: 'PUT',
      body: JSON.stringify(input),
    }),

  saveCustomer: (input: Partial<Customer> & { name: string; expectedVersion?: number }) =>
    request<{ customer: Customer; revision: number }>(
      input.id ? `/customers/${input.id}` : '/customers',
      { method: input.id ? 'PUT' : 'POST', body: JSON.stringify(input) }
    ),

  saveStaff: (input: Partial<StaffMember> & { fullName: string; designation: string; location: string; expectedVersion?: number }) =>
    request<{ staff: StaffMember; revision: number }>(
      input.id ? `/staff/${input.id}` : '/staff',
      { method: input.id ? 'PUT' : 'POST', body: JSON.stringify(input) }
    ),

  saveItem: (input: Partial<ItemMaster> & { name: string; code: string; defaultBillingMethod: string; expectedVersion?: number }) =>
    request<{ item: ItemMaster; revision: number }>(
      input.id ? `/items/${input.id}` : '/items',
      { method: input.id ? 'PUT' : 'POST', body: JSON.stringify(input) }
    ),

  savePacket: (input: { id?: string; name: string; weightGrams: string; expectedVersion?: number }) =>
    request<{ packet: PacketPreset; revision: number }>(
      input.id ? `/packets/${input.id}` : '/packets',
      { method: input.id ? 'PUT' : 'POST', body: JSON.stringify(input) }
    ),

  postInvoice: (payload: any) =>
    request<{ transaction: TransactionRecord; revision: number }>('/transactions/invoice', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  postAdvance: (payload: any) =>
    request<{ transaction: TransactionRecord; revision: number }>('/transactions/advance', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  postSettlement: (payload: any) =>
    request<{ transaction: TransactionRecord; revision: number }>('/transactions/settlement', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  postDirectPayment: (payload: any) =>
    request<{ transaction: TransactionRecord; revision: number }>('/transactions/direct-payment', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  postExpense: (payload: any) =>
    request<{ transaction: TransactionRecord; revision: number }>('/transactions/expense', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  reverseTransaction: (txId: string, reason: string) =>
    request<{ transaction: TransactionRecord; revision: number }>(`/transactions/${txId}/reverse`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  saveProfile: (payload: any) =>
    request<{ profile: CompanyProfile; revision: number }>('/settings/profile', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  uploadLogo: (dataUrl: string | null) =>
    request<{ profile: CompanyProfile; revision: number }>('/settings/logo', {
      method: 'POST',
      body: JSON.stringify({ dataUrl }),
    }),

  saveUser: (payload: any) =>
    request<{ user: UserAccount; revision: number }>(
      payload.id ? `/settings/users/${payload.id}` : '/settings/users',
      { method: payload.id ? 'PUT' : 'POST', body: JSON.stringify(payload) }
    ),

  updateSecurity: (payload: Partial<SecuritySettings>) =>
    request<{ security: SecuritySettings; revision: number }>('/settings/security', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  approveDevice: (label: string) =>
    request<{ device: ApprovedDevice; revision: number }>('/settings/devices/approve', {
      method: 'POST',
      body: JSON.stringify({ label }),
    }),

  revokeDevice: (deviceId: string) =>
    request<{ device: ApprovedDevice; revision: number }>(`/settings/devices/${deviceId}/revoke`, {
      method: 'POST',
    }),

  changePassword: (payload: { currentPassword: string; newPassword: string; confirmPassword: string }) =>
    request<{ ok: boolean; usingDefaultPassword?: boolean; updatedAt?: string }>('/settings/password', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getSupabaseStatus: () =>
    request<SupabaseConnectionStatus>('/settings/supabase'),

  connectSupabase: (payload: { projectUrl: string; publishableKey: string; serviceRoleKey?: string }) =>
    request<SupabaseConnectionStatus>('/settings/supabase/connect', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  testSupabaseConnection: () =>
    request<{ ok: boolean; error?: string; status: SupabaseConnectionStatus }>('/settings/supabase/test', {
      method: 'POST',
    }),

  disconnectSupabase: () =>
    request<SupabaseConnectionStatus>('/settings/supabase/disconnect', {
      method: 'POST',
      body: JSON.stringify({ confirm: true }),
    }),

  getSupabaseSqlScripts: () =>
    request<SupabaseSqlScriptsPayload>('/settings/supabase/sql-scripts'),

  getWhatsAppSettings: () =>
    request<WhatsAppSettingsSnapshot>('/settings/whatsapp'),

  updateWhatsAppSettings: (payload: Partial<Pick<WhatsAppRuntimeSettings, 'automationEnabled' | 'mode' | 'autoInvoiceSending' | 'autoCustomerReply'>>) =>
    request<WhatsAppSettingsSnapshot>('/settings/whatsapp', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  sendWhatsAppTestMessage: (payload: { to: string; message?: string }) =>
    request<{ ok: boolean; state: string; messageId?: string; error?: string; snapshot: WhatsAppSettingsSnapshot }>(
      '/settings/whatsapp/test',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  saveWhatsAppConsent: (
    customerId: string,
    payload: {
      whatsappNumber: string;
      phoneVerified: boolean;
      whatsappOptIn: boolean;
      optedOut?: boolean;
      authorized?: boolean;
      botPaused?: boolean;
    }
  ) =>
    request<WhatsAppSettingsSnapshot>(`/settings/whatsapp/customers/${encodeURIComponent(customerId)}/consent`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  createWhatsAppSession: (customerId: string, payload: { mode?: WhatsAppModeType; ttlHours?: number }) =>
    request<WhatsAppSettingsSnapshot>(`/settings/whatsapp/customers/${encodeURIComponent(customerId)}/session`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  resumeWhatsAppBot: (customerId: string, payload: { mode?: WhatsAppModeType; whatsappNumber?: string }) =>
    request<WhatsAppSettingsSnapshot>(`/settings/whatsapp/customers/${encodeURIComponent(customerId)}/resume`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  resolveWhatsAppTask: (taskId: string) =>
    request<WhatsAppSettingsSnapshot>(`/settings/whatsapp/tasks/${encodeURIComponent(taskId)}/resolve`, {
      method: 'POST',
    }),
};

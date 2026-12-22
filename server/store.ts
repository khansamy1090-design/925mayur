import crypto from 'crypto';
import {
  computeInvoiceDraft,
  computePartyBalance,
  isValidDateStr,
  validateCashAgainstSilverSplit,
  validateChronologicalStock,
  type DraftLineInput,
} from '../shared/accounting.ts';
import {
  computeFineMg,
  getTodayIST,
  parseGramsToMg,
  parsePurityToMilli,
  parseRupeesToPaise,
  toBigInt,
} from '../shared/exact.ts';
import {
  ALL_MODULES,
  DEFAULT_PINNED_IDS,
  DEFAULT_SHORTCUT_KEYS,
  PAYMENT_MODES,
  SHORTCUT_ACTIONS,
  TRANSACTION_META,
} from '../shared/constants.ts';
import type {
  ApprovedDevice,
  AuditEvent,
  BillingMethod,
  CompanyProfile,
  CompanySnapshot,
  Customer,
  ItemMaster,
  PacketPreset,
  PartySnapshot,
  PaymentMode,
  PhysicalLocation,
  SecuritySettings,
  StaffMember,
  TransactionRecord,
  TransactionType,
  UserAccount,
  UserPreferences,
  WorkspaceState,
} from '../shared/types.ts';

interface IdempotencyEntry {
  key: string;
  payloadHash: string;
  result: TransactionRecord;
  createdAt: string;
}

function hashPayload(obj: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex');
}

function uid(prefix: string): string {
  return `${prefix}_${crypto.randomUUID()}`;
}

export class StoreError extends Error {
  status: number;
  fieldErrors?: Record<string, string>;
  constructor(message: string, status = 400, fieldErrors?: Record<string, string>) {
    super(message);
    this.status = status;
    this.fieldErrors = fieldErrors;
  }
}

/**
 * Isolated workspace engine used for:
 * 1) Explicit Local Preview mode when Supabase is not yet configured (dev only)
 * 2) Isolated automated tests (Acceptance Tests A–H)
 *
 * Production uses Supabase PostgreSQL + Auth + RLS + RPC transactions in /supabase/migrations.
 */
export class SilverdeskWorkspace {
  workspaceId = 'ws_default';
  mode: 'local_preview' | 'supabase' = 'local_preview';
  projectHost: string | null = null;
  revision = 1;
  lastSyncAt: string | null = null;

  private txSeq = 1000;
  private customerSeq = 100;
  private staffSeq = 100;
  private itemSeq = 100;
  private packetSeq = 100;
  private userSeq = 101;

  private mutex: Promise<void> = Promise.resolve();

  profile: CompanyProfile = {
    companyName: '',
    mobile: '',
    email: '',
    website: '',
    gstin: '',
    pan: '',
    address: '',
    invoiceNote: '',
    logoDataUrl: null,
    logoMime: null,
    logoVersion: 0,
    logoUpdatedAt: null,
    version: 1,
    updatedAt: null,
  };

  security: SecuritySettings = {
    approvedDeviceMode: false,
    maxApprovedDevices: 4,
    ownerOnlyMode: true,
    mfaRequired: false,
  };

  customers: Customer[] = [];
  staff: StaffMember[] = [];
  items: ItemMaster[] = [];
  packets: PacketPreset[] = [];
  users: UserAccount[] = [];
  devices: ApprovedDevice[] = [];
  transactions: TransactionRecord[] = [];
  auditEvents: AuditEvent[] = [];
  preferencesByUser: Map<string, UserPreferences> = new Map();
  idempotency: Map<string, IdempotencyEntry> = new Map();

  constructor(mode: 'local_preview' | 'supabase' = 'local_preview') {
    this.mode = mode;
    const now = new Date().toISOString();
    // Configure just the owner identity (no real email, no password, no fake data!)
    const owner: UserAccount = {
      id: 'user_owner_101',
      code: 'U-101',
      fullName: 'Owner',
      email: 'owner@workspace.local',
      role: 'Owner',
      status: 'Active',
      modules: [...ALL_MODULES],
      isOwner: true,
      mfaEnabled: false,
      provisioned: false,
      createdAt: now,
      updatedAt: now,
    };
    this.users.push(owner);
    this.preferencesByUser.set(owner.id, {
      pinnedShortcutIds: [...DEFAULT_PINNED_IDS],
      shortcutKeys: { ...DEFAULT_SHORTCUT_KEYS },
      updatedAt: now,
    });
  }

  /** Serialize mutations like a PostgreSQL row/sequence transaction lock */
  async withLock<T>(fn: () => T | Promise<T>): Promise<T> {
    let release!: () => void;
    const prev = this.mutex;
    this.mutex = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private bumpRevision() {
    this.revision += 1;
    this.lastSyncAt = new Date().toISOString();
  }

  private appendAudit(actor: UserAccount, action: string, recordRef: string, location: string, reason = '', details = '') {
    const now = new Date().toISOString();
    this.auditEvents.unshift({
      id: uid('aud'),
      timestamp: now,
      businessDate: getTodayIST(),
      actorUserId: actor.id,
      actorName: actor.fullName,
      action,
      recordRef,
      location,
      reason,
      details,
    });
  }

  private buildCompanySnapshot(): CompanySnapshot {
    return {
      companyName: this.profile.companyName,
      mobile: this.profile.mobile,
      email: this.profile.email,
      website: this.profile.website,
      gstin: this.profile.gstin,
      pan: this.profile.pan,
      address: this.profile.address,
      invoiceNote: this.profile.invoiceNote,
      logoVersion: this.profile.logoVersion,
      logoDataUrl: this.profile.logoDataUrl,
    };
  }

  private buildPartySnapshot(party: Customer): PartySnapshot {
    return {
      id: party.id,
      code: party.code,
      name: party.name,
      mobile: party.mobile,
      email: party.email,
      city: party.city,
      gstin: party.gstin,
      address: party.address,
    };
  }

  getOwner(): UserAccount {
    return this.users.find((u) => u.isOwner) || this.users[0];
  }

  getPreferences(userId: string): UserPreferences {
    const existing = this.preferencesByUser.get(userId);
    if (existing) return existing;
    const def: UserPreferences = {
      pinnedShortcutIds: [...DEFAULT_PINNED_IDS],
      shortcutKeys: { ...DEFAULT_SHORTCUT_KEYS },
      updatedAt: null,
    };
    this.preferencesByUser.set(userId, def);
    return def;
  }

  getSequences() {
    return {
      txSeq: this.txSeq,
      customerSeq: this.customerSeq,
      staffSeq: this.staffSeq,
      itemSeq: this.itemSeq,
      packetSeq: this.packetSeq,
      userSeq: this.userSeq,
    };
  }

  setSequences(seq: Partial<{ txSeq: number; customerSeq: number; staffSeq: number; itemSeq: number; packetSeq: number; userSeq: number }>) {
    if (typeof seq.txSeq === 'number' && Number.isFinite(seq.txSeq)) this.txSeq = seq.txSeq;
    if (typeof seq.customerSeq === 'number' && Number.isFinite(seq.customerSeq)) this.customerSeq = seq.customerSeq;
    if (typeof seq.staffSeq === 'number' && Number.isFinite(seq.staffSeq)) this.staffSeq = seq.staffSeq;
    if (typeof seq.itemSeq === 'number' && Number.isFinite(seq.itemSeq)) this.itemSeq = seq.itemSeq;
    if (typeof seq.packetSeq === 'number' && Number.isFinite(seq.packetSeq)) this.packetSeq = seq.packetSeq;
    if (typeof seq.userSeq === 'number' && Number.isFinite(seq.userSeq)) this.userSeq = seq.userSeq;
  }

  getSnapshot(user: UserAccount, currentDeviceId?: string): WorkspaceState {
    // Strip private details if user lacks Settings access? Return filtered devices/users cleanly
    const canSeeSettings = user.isOwner || user.modules.includes('Settings');
    return {
      mode: this.mode,
      workspaceId: this.workspaceId,
      workspaceName: this.profile.companyName || 'My showroom',
      projectHost: this.projectHost,
      revision: this.revision,
      lastSyncAt: this.lastSyncAt,
      currentUser: user,
      security: { ...this.security },
      profile: { ...this.profile },
      preferences: this.getPreferences(user.id),
      customers: [...this.customers],
      staff: [...this.staff],
      items: [...this.items],
      packets: [...this.packets],
      users: canSeeSettings ? [...this.users] : [user],
      devices: canSeeSettings
        ? this.devices.map((d) => ({ ...d, current: d.id === currentDeviceId }))
        : [],
      transactions: [...this.transactions],
      auditEvents: canSeeSettings ? [...this.auditEvents] : [],
    };
  }

  // ===== Preferences & Shortcuts =====
  async savePreferences(user: UserAccount, input: { pinnedShortcutIds?: string[]; shortcutKeys?: Record<string, string> }) {
    return this.withLock(() => {
      const validIds = new Set(SHORTCUT_ACTIONS.map((a) => a.id));
      const cur = this.getPreferences(user.id);
      let nextPinned = cur.pinnedShortcutIds;
      let nextKeys = { ...cur.shortcutKeys };

      if (Array.isArray(input.pinnedShortcutIds)) {
        const seen = new Set<string>();
        nextPinned = [];
        for (const id of input.pinnedShortcutIds) {
          if (validIds.has(id) && !seen.has(id)) {
            seen.add(id);
            nextPinned.push(id);
          }
        }
      }

      if (input.shortcutKeys && typeof input.shortcutKeys === 'object') {
        const usedCombos = new Set<string>();
        const cleaned: Record<string, string> = {};
        for (const [actionId, rawCombo] of Object.entries(input.shortcutKeys)) {
          if (!validIds.has(actionId)) continue;
          const combo = String(rawCombo || '').trim();
          if (!combo) continue;
          const norm = combo.toUpperCase().replace(/\s+/g, '');
          if (norm === 'CTRL+K' || norm === 'CMD+K' || norm === 'META+K') {
            throw new StoreError('Ctrl+K is reserved for global search.', 400);
          }
          if (usedCombos.has(norm)) {
            throw new StoreError(`Duplicate shortcut "${combo}" is already assigned.`, 400);
          }
          usedCombos.add(norm);
          cleaned[actionId] = combo;
        }
        nextKeys = cleaned;
      }

      const saved: UserPreferences = {
        pinnedShortcutIds: nextPinned,
        shortcutKeys: nextKeys,
        updatedAt: new Date().toISOString(),
      };
      this.preferencesByUser.set(user.id, saved);
      this.bumpRevision();
      return saved;
    });
  }

  // ===== Masters =====
  async saveCustomer(
    actor: UserAccount,
    input: {
      id?: string;
      name: string;
      mobile?: string;
      email?: string;
      city?: string;
      gstin?: string;
      address?: string;
      expectedVersion?: number;
    }
  ): Promise<Customer> {
    return this.withLock(() => {
      const name = String(input.name || '').trim();
      if (!name) throw new StoreError('Customer / Party name is required.', 400, { name: 'Required' });
      const now = new Date().toISOString();

      if (input.id) {
        const existing = this.customers.find((c) => c.id === input.id);
        if (!existing) throw new StoreError('Customer not found.', 404);
        if (input.expectedVersion !== undefined && input.expectedVersion !== existing.version) {
          throw new StoreError('This customer was modified on another device. Reload to resolve the conflict.', 409);
        }
        existing.name = name;
        existing.mobile = String(input.mobile || '').trim();
        existing.email = String(input.email || '').trim();
        existing.city = String(input.city || '').trim();
        existing.gstin = String(input.gstin || '').trim().toUpperCase();
        existing.address = String(input.address || '').trim();
        existing.version += 1;
        existing.updatedAt = now;
        this.appendAudit(actor, 'Updated customer', existing.code, 'All locations', '', existing.name);
        this.bumpRevision();
        return { ...existing };
      }

      this.customerSeq += 1;
      const rec: Customer = {
        id: uid('cust'),
        code: `C-${this.customerSeq}`,
        name,
        mobile: String(input.mobile || '').trim(),
        email: String(input.email || '').trim(),
        city: String(input.city || '').trim(),
        gstin: String(input.gstin || '').trim().toUpperCase(),
        address: String(input.address || '').trim(),
        version: 1,
        createdAt: now,
        updatedAt: now,
      };
      this.customers.push(rec);
      this.appendAudit(actor, 'Added customer', rec.code, 'All locations', '', rec.name);
      this.bumpRevision();
      return { ...rec };
    });
  }

  async saveStaff(
    actor: UserAccount,
    input: {
      id?: string;
      fullName: string;
      mobile?: string;
      email?: string;
      designation: string;
      location: PhysicalLocation;
      address?: string;
      expectedVersion?: number;
    }
  ): Promise<StaffMember> {
    return this.withLock(() => {
      const fullName = String(input.fullName || '').trim();
      const designation = String(input.designation || '').trim();
      if (!fullName) throw new StoreError('Full name is required.', 400, { fullName: 'Required' });
      if (!designation) throw new StoreError('Designation is required.', 400, { designation: 'Required' });
      if (input.location !== 'Showroom' && input.location !== 'Warehouse') {
        throw new StoreError('Location must be Showroom or Warehouse.', 400);
      }
      const now = new Date().toISOString();

      if (input.id) {
        const existing = this.staff.find((s) => s.id === input.id);
        if (!existing) throw new StoreError('Staff member not found.', 404);
        if (input.expectedVersion !== undefined && input.expectedVersion !== existing.version) {
          throw new StoreError('This staff record was updated elsewhere. Reload and try again.', 409);
        }
        existing.fullName = fullName;
        existing.mobile = String(input.mobile || '').trim();
        existing.email = String(input.email || '').trim();
        existing.designation = designation;
        existing.location = input.location;
        existing.address = String(input.address || '').trim();
        existing.version += 1;
        existing.updatedAt = now;
        this.appendAudit(actor, 'Updated staff member', existing.code, input.location, '', fullName);
        this.bumpRevision();
        return { ...existing };
      }

      this.staffSeq += 1;
      const rec: StaffMember = {
        id: uid('stf'),
        code: `ST-${this.staffSeq}`,
        fullName,
        mobile: String(input.mobile || '').trim(),
        email: String(input.email || '').trim(),
        designation,
        location: input.location,
        address: String(input.address || '').trim(),
        version: 1,
        createdAt: now,
        updatedAt: now,
      };
      this.staff.push(rec);
      this.appendAudit(actor, 'Added staff member', rec.code, rec.location, '', fullName);
      this.bumpRevision();
      return { ...rec };
    });
  }

  async saveItem(
    actor: UserAccount,
    input: {
      id?: string;
      name: string;
      code: string;
      category?: string;
      defaultBillingMethod: BillingMethod;
      expectedVersion?: number;
    }
  ): Promise<ItemMaster> {
    return this.withLock(() => {
      const name = String(input.name || '').trim();
      const code = String(input.code || '').trim().toUpperCase();
      const category = String(input.category || '').trim();
      if (!name) throw new StoreError('Item name is required.', 400, { name: 'Required' });
      if (!code) throw new StoreError('Item code is required.', 400, { code: 'Required' });
      if (/[\x00-\x1f\x7f]/.test(code)) throw new StoreError('Item code cannot contain control characters.', 400, { code: 'Invalid characters' });
      if (code.length > 30) throw new StoreError('Item code cannot exceed 30 characters.', 400, { code: 'Max 30 characters' });
      if (input.defaultBillingMethod !== 'By weight' && input.defaultBillingMethod !== 'Per piece') {
        throw new StoreError('Invalid billing method.', 400);
      }
      const dup = this.items.find((it) => it.code.toUpperCase() === code && it.id !== input.id);
      if (dup) throw new StoreError(`Item code "${code}" already exists.`, 409, { code: 'Duplicate code' });
      const now = new Date().toISOString();

      if (input.id) {
        const existing = this.items.find((it) => it.id === input.id);
        if (!existing) throw new StoreError('Item not found.', 404);
        if (input.expectedVersion !== undefined && input.expectedVersion !== existing.version) {
          throw new StoreError('This item was modified on another device. Reload to resolve.', 409);
        }
        if (existing.codeLocked && existing.code !== code) {
          throw new StoreError('Item code is locked because it is already used in transactions.', 400, {
            code: 'Code is locked after use',
          });
        }
        existing.name = name;
        existing.code = code;
        existing.category = category;
        existing.defaultBillingMethod = input.defaultBillingMethod;
        existing.version += 1;
        existing.updatedAt = now;
        this.appendAudit(actor, 'Updated item', existing.itemIdCode, 'All locations', '', `${code} · ${name}`);
        this.bumpRevision();
        return { ...existing };
      }

      this.itemSeq += 1;
      const rec: ItemMaster = {
        id: uid('itm'),
        itemIdCode: `I-${this.itemSeq}`,
        code,
        name,
        category,
        defaultBillingMethod: input.defaultBillingMethod,
        codeLocked: false,
        version: 1,
        createdAt: now,
        updatedAt: now,
      };
      this.items.push(rec);
      this.appendAudit(actor, 'Added item', rec.itemIdCode, 'All locations', '', `${code} · ${name}`);
      this.bumpRevision();
      return { ...rec };
    });
  }

  async savePacket(
    actor: UserAccount,
    input: { id?: string; name: string; weightGrams: string; expectedVersion?: number }
  ): Promise<PacketPreset> {
    return this.withLock(() => {
      const name = String(input.name || '').trim();
      if (!name) throw new StoreError('Packet name is required.', 400, { name: 'Required' });
      const wRes = parseGramsToMg(input.weightGrams, { fieldName: 'Weight per packet (g)' });
      if (!wRes.ok || wRes.value <= 0n) {
        throw new StoreError(wRes.error || 'Weight per packet must be positive.', 400, {
          weightGrams: wRes.error || 'Must be positive',
        });
      }
      const dup = this.packets.find((p) => p.name.toLowerCase() === name.toLowerCase() && p.id !== input.id);
      if (dup) throw new StoreError(`Packet preset "${name}" already exists.`, 409, { name: 'Duplicate name' });
      const now = new Date().toISOString();

      if (input.id) {
        const existing = this.packets.find((p) => p.id === input.id);
        if (!existing) throw new StoreError('Packet preset not found.', 404);
        if (input.expectedVersion !== undefined && input.expectedVersion !== existing.version) {
          throw new StoreError('This packet preset was updated elsewhere. Reload and try again.', 409);
        }
        existing.name = name;
        existing.weightMg = wRes.value.toString();
        existing.version += 1;
        existing.updatedAt = now;
        this.appendAudit(actor, 'Updated packet preset', existing.code, 'All locations', '', name);
        this.bumpRevision();
        return { ...existing };
      }

      this.packetSeq += 1;
      const rec: PacketPreset = {
        id: uid('pkt'),
        code: `PK-${this.packetSeq}`,
        name,
        weightMg: wRes.value.toString(),
        version: 1,
        createdAt: now,
        updatedAt: now,
      };
      this.packets.push(rec);
      this.appendAudit(actor, 'Added packet preset', rec.code, 'All locations', '', name);
      this.bumpRevision();
      return { ...rec };
    });
  }

  // ===== Company Profile & Logo =====
  async saveProfile(
    actor: UserAccount,
    input: {
      companyName: string;
      mobile?: string;
      email?: string;
      website?: string;
      gstin?: string;
      pan?: string;
      address: string;
      invoiceNote?: string;
      expectedVersion?: number;
    }
  ): Promise<CompanyProfile> {
    return this.withLock(() => {
      const companyName = String(input.companyName || '').trim();
      const address = String(input.address || '').trim();
      if (!companyName) throw new StoreError('Company name is required.', 400, { companyName: 'Required' });
      if (!address) throw new StoreError('Company address is required.', 400, { address: 'Required' });
      if (input.expectedVersion !== undefined && input.expectedVersion !== this.profile.version) {
        throw new StoreError('Company profile was modified elsewhere. Reload and try again.', 409);
      }
      this.profile.companyName = companyName;
      this.profile.mobile = String(input.mobile || '').trim();
      this.profile.email = String(input.email || '').trim();
      this.profile.website = String(input.website || '').trim();
      this.profile.gstin = String(input.gstin || '').trim().toUpperCase();
      this.profile.pan = String(input.pan || '').trim().toUpperCase();
      this.profile.address = address;
      this.profile.invoiceNote = String(input.invoiceNote || '').trim();
      this.profile.version += 1;
      this.profile.updatedAt = new Date().toISOString();
      this.appendAudit(actor, 'Updated company profile', 'PROFILE', 'All locations', '', companyName);
      this.bumpRevision();
      return { ...this.profile };
    });
  }

  async setLogo(actor: UserAccount, dataUrl: string | null, mime: string | null): Promise<CompanyProfile> {
    return this.withLock(() => {
      const now = new Date().toISOString();
      if (dataUrl === null) {
        this.profile.logoDataUrl = null;
        this.profile.logoMime = null;
        this.profile.logoVersion += 1;
        this.profile.logoUpdatedAt = now;
        this.appendAudit(actor, 'Removed company logo', 'LOGO', 'All locations');
        this.bumpRevision();
        return { ...this.profile };
      }
      this.profile.logoDataUrl = dataUrl;
      this.profile.logoMime = mime;
      this.profile.logoVersion += 1;
      this.profile.logoUpdatedAt = now;
      this.appendAudit(actor, 'Uploaded company logo', `LOGO-v${this.profile.logoVersion}`, 'All locations');
      this.bumpRevision();
      return { ...this.profile };
    });
  }

  // ===== Users & Security =====
  async saveUser(
    actor: UserAccount,
    input: {
      id?: string;
      fullName: string;
      email: string;
      role: 'Owner' | 'Staff' | 'Accountant';
      status: 'Active' | 'Inactive';
      modules: UserAccount['modules'];
    }
  ): Promise<UserAccount> {
    return this.withLock(() => {
      if (!actor.isOwner) throw new StoreError('Only the owner can manage users.', 403);
      const fullName = String(input.fullName || '').trim();
      const email = String(input.email || '').trim().toLowerCase();
      if (!fullName || !email) throw new StoreError('Full name and email are required.', 400);
      const now = new Date().toISOString();

      if (input.id) {
        const existing = this.users.find((u) => u.id === input.id);
        if (!existing) throw new StoreError('User not found.', 404);
        if (existing.isOwner) {
          if (input.status !== 'Active') throw new StoreError('Cannot deactivate the owner account.', 400);
          existing.fullName = fullName;
          existing.email = email;
          existing.modules = [...ALL_MODULES];
        } else {
          existing.fullName = fullName;
          existing.email = email;
          existing.role = input.role;
          existing.status = input.status;
          existing.modules = input.modules.filter((m) => ALL_MODULES.includes(m));
        }
        existing.updatedAt = now;
        this.appendAudit(actor, 'Updated user permissions', existing.code, 'All locations', '', `${email} (${existing.status})`);
        this.bumpRevision();
        return { ...existing };
      }

      if (this.users.some((u) => u.email.toLowerCase() === email)) {
        throw new StoreError('A user with this email already exists.', 409);
      }
      this.userSeq += 1;
      const rec: UserAccount = {
        id: uid('usr'),
        code: `U-${this.userSeq}`,
        fullName,
        email,
        role: input.role === 'Owner' ? 'Staff' : input.role,
        status: input.status,
        modules: input.modules.filter((m) => ALL_MODULES.includes(m)),
        isOwner: false,
        mfaEnabled: false,
        provisioned: false,
        createdAt: now,
        updatedAt: now,
      };
      this.users.push(rec);
      this.appendAudit(actor, 'Added user record', rec.code, 'All locations', '', `${email} (${rec.role})`);
      this.bumpRevision();
      return { ...rec };
    });
  }

  async updateSecurity(actor: UserAccount, patch: Partial<SecuritySettings>): Promise<SecuritySettings> {
    return this.withLock(() => {
      if (!actor.isOwner) throw new StoreError('Only the owner can update security settings.', 403);
      if (patch.maxApprovedDevices !== undefined) {
        const n = Math.max(1, Math.min(20, Math.floor(Number(patch.maxApprovedDevices) || 4)));
        this.security.maxApprovedDevices = n;
      }
      if (patch.approvedDeviceMode !== undefined) this.security.approvedDeviceMode = Boolean(patch.approvedDeviceMode);
      if (patch.ownerOnlyMode !== undefined) this.security.ownerOnlyMode = Boolean(patch.ownerOnlyMode);
      if (patch.mfaRequired !== undefined) this.security.mfaRequired = Boolean(patch.mfaRequired);
      this.appendAudit(actor, 'Updated security settings', 'SECURITY', 'All locations', '', JSON.stringify(this.security));
      this.bumpRevision();
      return { ...this.security };
    });
  }

  async approveDevice(actor: UserAccount, label: string): Promise<ApprovedDevice> {
    return this.withLock(() => {
      if (!actor.isOwner) throw new StoreError('Only the owner can approve devices.', 403);
      const active = this.devices.filter((d) => !d.revokedAt);
      if (active.length >= this.security.maxApprovedDevices) {
        throw new StoreError(`Maximum of ${this.security.maxApprovedDevices} active devices reached. Revoke a device first.`, 400);
      }
      const now = new Date().toISOString();
      const dev: ApprovedDevice = {
        id: uid('dev'),
        label: String(label || 'Device').trim().slice(0, 60),
        userId: actor.id,
        userEmail: actor.email,
        createdAt: now,
        lastActiveAt: now,
        revokedAt: null,
      };
      this.devices.push(dev);
      this.appendAudit(actor, 'Approved device', dev.id, 'All locations', '', dev.label);
      this.bumpRevision();
      return { ...dev };
    });
  }

  async revokeDevice(actor: UserAccount, deviceId: string): Promise<ApprovedDevice> {
    return this.withLock(() => {
      if (!actor.isOwner) throw new StoreError('Only the owner can revoke devices.', 403);
      const dev = this.devices.find((d) => d.id === deviceId);
      if (!dev) throw new StoreError('Device not found.', 404);
      dev.revokedAt = new Date().toISOString();
      this.appendAudit(actor, 'Revoked device', dev.id, 'All locations', '', dev.label);
      this.bumpRevision();
      return { ...dev };
    });
  }

  // ===== Atomic Transaction Posting =====
  private nextRef(type: TransactionType): { seqNumber: number; reference: string } {
    this.txSeq += 1;
    const prefix = TRANSACTION_META[type].prefix;
    return { seqNumber: this.txSeq, reference: `${prefix}-${this.txSeq}` };
  }

  private checkIdempotency(idempotencyKey: string, payloadHash: string): TransactionRecord | null {
    const key = String(idempotencyKey || '').trim();
    if (!key) throw new StoreError('A unique idempotency key is required for every save.', 400);
    const existing = this.idempotency.get(key);
    if (!existing) return null;
    if (existing.payloadHash !== payloadHash) {
      throw new StoreError('Idempotency key was already used with a different payload.', 409);
    }
    return existing.result;
  }

  async postInvoice(
    actor: UserAccount,
    input: {
      idempotencyKey: string;
      direction: 'inward' | 'outward';
      businessDate: string;
      partyId: string;
      location: PhysicalLocation;
      remarks?: string;
      lines: DraftLineInput[];
    }
  ): Promise<TransactionRecord> {
    const pHash = hashPayload({ op: 'invoice', ...input });
    return this.withLock(() => {
      const replay = this.checkIdempotency(input.idempotencyKey, pHash);
      if (replay) return replay;

      if (!isValidDateStr(input.businessDate)) throw new StoreError('Invalid business date.', 400);
      if (input.location !== 'Showroom' && input.location !== 'Warehouse') {
        throw new StoreError('Choose Showroom or Warehouse before saving.', 400);
      }
      const party = this.customers.find((c) => c.id === input.partyId);
      if (!party) throw new StoreError('Select a valid customer / party.', 400);
      const remarks = String(input.remarks || '').trim();
      if (remarks.length > 300) throw new StoreError('Remarks cannot exceed 300 characters.', 400);

      const computed = computeInvoiceDraft(input.lines, this.items, this.packets);
      if (!computed.valid) {
        throw new StoreError(computed.errorList[0] || 'Fix validation errors before saving.', 400, computed.errors);
      }

      const type: TransactionType = input.direction === 'inward' ? 'jewellery_purchase' : 'jewellery_sale';

      // Auto-resolve residual weight for per-piece sale of a uniquely identified weighed lot!
      const affectedItems = new Set<string>();
      for (const line of computed.lines) {
        affectedItems.add(line.itemId);
        if (input.direction === 'outward' && line.billingMethod === 'Per piece') {
          const actEntered = toBigInt(line.physicalActualMg);
          const finEntered = toBigInt(line.physicalFineMg);
          if (actEntered === 0n && finEntered === 0n) {
            // Check remaining open lots for this item at this location
            const openLots = this.findOpenLots(line.itemId, input.location, input.businessDate);
            if (openLots.length === 1 && openLots[0].originallyWeighed && openLots[0].qtyRemaining === line.qty) {
              // Last piece(s) of a uniquely identified weighed lot: consume exact residual weight!
              line.physicalLotId = openLots[0].lotId;
              line.physicalActualMg = openLots[0].actualMgRemaining;
              line.physicalFineMg = openLots[0].fineMgRemaining;
            }
          }
        }
      }

      const physicalFine = computed.lines.reduce(
        (acc, l) => acc + toBigInt(l.billingMethod === 'By weight' ? l.fineMg : l.physicalFineMg),
        0n
      );

      const { seqNumber, reference } = this.nextRef(type);
      const now = new Date().toISOString();
      const tx: TransactionRecord = {
        id: uid('tx'),
        reference,
        seqNumber,
        type,
        businessDate: input.businessDate,
        createdAt: now,
        location: input.location,
        partyId: party.id,
        partySnapshot: this.buildPartySnapshot(party),
        companySnapshot: this.buildCompanySnapshot(),
        remarks,
        paymentMode: null,
        advanceKind: null,
        settlementMethod: null,
        grossMg: computed.grossMg.toString(),
        packetTotalMg: computed.packetTotalMg.toString(),
        totalActualMg: computed.totalActualMg.toString(),
        unpricedActualMg: computed.unpricedActualMg.toString(),
        unpricedFineMg: computed.unpricedFineMg.toString(),
        fineMg: computed.fineMg.toString(),
        physicalFineInMg: input.direction === 'inward' ? physicalFine.toString() : '0',
        physicalFineOutMg: input.direction === 'outward' ? physicalFine.toString() : '0',
        silverAmountPaise: computed.silverAmountPaise.toString(),
        makingChargesPaise: computed.makingChargesPaise.toString(),
        pieceAmountPaise: computed.pieceAmountPaise.toString(),
        courierPaise: '0',
        pricedSilverPaidPaise: '0',
        rateCutAmountPaise: '0',
        rateCutRateScaled: '0',
        rateCutWeightMg: '0',
        cashInPaise: '0',
        cashOutPaise: '0',
        totalAmountPaise: computed.totalAmountPaise.toString(),
        totalQty: computed.totalQty,
        linkedInvoiceId: null,
        linkedInvoiceRef: null,
        reasonForExpense: null,
        reversedByTxId: null,
        reversalOfTxId: null,
        reversalReason: null,
        isReversal: false,
        actorUserId: actor.id,
        actorName: actor.fullName,
        idempotencyKey: input.idempotencyKey,
        lines: computed.lines,
        allocationNote: null,
      };

      // Chronological stock validation BEFORE committing!
      const stockCheck = validateChronologicalStock([...this.transactions, tx], this.items, affectedItems);
      if (!stockCheck.ok) {
        this.txSeq -= 1; // keep sequence contiguous on rejected write
        throw new StoreError(stockCheck.error || 'Insufficient stock.', 400);
      }

      // Lock item codes used in transactions
      for (const id of affectedItems) {
        const it = this.items.find((x) => x.id === id);
        if (it) it.codeLocked = true;
      }

      this.transactions.push(tx);
      this.idempotency.set(input.idempotencyKey, {
        key: input.idempotencyKey,
        payloadHash: pHash,
        result: tx,
        createdAt: now,
      });
      this.appendAudit(actor, TRANSACTION_META[type].meaning, tx.reference, tx.location, remarks, party.name);
      this.bumpRevision();
      return tx;
    });
  }

  private findOpenLots(itemId: string, location: PhysicalLocation, asOfDate: string) {
    // Mirrors computeStockSummary FIFO / explicit lot tracking including reversals
    const lots = new Map<string, { lotId: string; qtyRemaining: number; actualMgRemaining: string; fineMgRemaining: string; originallyWeighed: boolean }>();
    const fifoAllocations = new Map<string, Array<{ lotId: string; takeQty: number; takeAct: bigint; takeFine: bigint }>>();
    const sorted = [...this.transactions]
      .filter((t) => t.businessDate <= asOfDate && t.location === location)
      .sort((a, b) => (a.businessDate !== b.businessDate ? (a.businessDate < b.businessDate ? -1 : 1) : a.seqNumber - b.seqNumber));

    for (const tx of sorted) {
      if (tx.type !== 'jewellery_purchase' && tx.type !== 'jewellery_sale') continue;
      for (const l of tx.lines) {
        if (l.itemId !== itemId) continue;
        const aMg = toBigInt(l.billingMethod === 'By weight' ? l.actualMg : l.physicalActualMg);
        const fMg = toBigInt(l.billingMethod === 'By weight' ? l.fineMg : l.physicalFineMg);
        if (tx.type === 'jewellery_purchase' && !tx.isReversal) {
          lots.set(`${tx.id}:${l.id}`, {
            lotId: `${tx.id}:${l.id}`,
            qtyRemaining: l.qty,
            actualMgRemaining: aMg.toString(),
            fineMgRemaining: fMg.toString(),
            originallyWeighed: l.billingMethod === 'By weight',
          });
        } else if (tx.type === 'jewellery_sale' && !tx.isReversal) {
          if (l.physicalLotId && lots.has(l.physicalLotId)) {
            const lot = lots.get(l.physicalLotId)!;
            lot.qtyRemaining -= l.qty;
            lot.actualMgRemaining = (toBigInt(lot.actualMgRemaining) - aMg).toString();
            lot.fineMgRemaining = (toBigInt(lot.fineMgRemaining) - fMg).toString();
          } else {
            const recorded: Array<{ lotId: string; takeQty: number; takeAct: bigint; takeFine: bigint }> = [];
            let remQty = l.qty;
            let remAct = aMg;
            let remFine = fMg;
            for (const lot of lots.values()) {
              if (remQty <= 0) break;
              if (lot.qtyRemaining <= 0) continue;
              const take = Math.min(lot.qtyRemaining, remQty);
              const lotAct = toBigInt(lot.actualMgRemaining);
              const lotFine = toBigInt(lot.fineMgRemaining);
              const takeAct = take === lot.qtyRemaining ? lotAct : remAct < lotAct ? remAct : lotAct;
              const takeFine = take === lot.qtyRemaining ? lotFine : remFine < lotFine ? remFine : lotFine;
              lot.qtyRemaining -= take;
              lot.actualMgRemaining = (lotAct - takeAct).toString();
              lot.fineMgRemaining = (lotFine - takeFine).toString();
              recorded.push({ lotId: lot.lotId, takeQty: take, takeAct, takeFine });
              remQty -= take;
              remAct -= takeAct;
              remFine -= takeFine;
            }
            fifoAllocations.set(`${tx.id}:${l.id}`, recorded);
          }
        } else if (tx.isReversal && tx.reversalOfTxId) {
          const origKey = `${tx.reversalOfTxId}:${l.id}`;
          if (tx.type === 'jewellery_purchase' && lots.has(origKey)) {
            const lot = lots.get(origKey)!;
            lot.qtyRemaining -= l.qty;
            lot.actualMgRemaining = (toBigInt(lot.actualMgRemaining) - aMg).toString();
            lot.fineMgRemaining = (toBigInt(lot.fineMgRemaining) - fMg).toString();
          } else if (tx.type === 'jewellery_sale') {
            if (l.physicalLotId && lots.has(l.physicalLotId)) {
              const lot = lots.get(l.physicalLotId)!;
              lot.qtyRemaining += l.qty;
              lot.actualMgRemaining = (toBigInt(lot.actualMgRemaining) + aMg).toString();
              lot.fineMgRemaining = (toBigInt(lot.fineMgRemaining) + fMg).toString();
            } else if (fifoAllocations.has(origKey)) {
              for (const alloc of fifoAllocations.get(origKey)!) {
                const lot = lots.get(alloc.lotId);
                if (!lot) continue;
                lot.qtyRemaining += alloc.takeQty;
                lot.actualMgRemaining = (toBigInt(lot.actualMgRemaining) + alloc.takeAct).toString();
                lot.fineMgRemaining = (toBigInt(lot.fineMgRemaining) + alloc.takeFine).toString();
              }
            }
          }
        }
      }
    }
    return [...lots.values()].filter((l) => l.qtyRemaining > 0);
  }

  async postAdvance(
    actor: UserAccount,
    input: {
      idempotencyKey: string;
      direction: 'inward' | 'outward';
      businessDate: string;
      partyId: string;
      location: PhysicalLocation;
      advanceKind: 'silver_metal' | 'making_charges';
      grossGrams?: string;
      purity?: string;
      amount?: string;
      paymentMode?: PaymentMode;
      remarks?: string;
    }
  ): Promise<TransactionRecord> {
    const pHash = hashPayload({ op: 'advance', ...input });
    return this.withLock(() => {
      const replay = this.checkIdempotency(input.idempotencyKey, pHash);
      if (replay) return replay;

      if (!isValidDateStr(input.businessDate)) throw new StoreError('Invalid business date.', 400);
      if (input.location !== 'Showroom' && input.location !== 'Warehouse') throw new StoreError('Invalid location.', 400);
      const party = this.customers.find((c) => c.id === input.partyId);
      if (!party) throw new StoreError('Select a valid customer / party.', 400);
      const remarks = String(input.remarks || '').trim();
      if (remarks.length > 300) throw new StoreError('Remarks cannot exceed 300 characters.', 400);

      let grossMg = 0n;
      let fineMg = 0n;
      let amountPaise = 0n;
      let mode: PaymentMode | null = null;

      if (input.advanceKind === 'silver_metal') {
        const gRes = parseGramsToMg(input.grossGrams, { fieldName: 'Gross weight (g)' });
        if (!gRes.ok || gRes.value <= 0n) throw new StoreError(gRes.error || 'Gross weight must be positive.', 400);
        const pRes = parsePurityToMilli(input.purity, { allowEmpty: true, fieldName: 'Purity (%)' });
        if (!pRes.ok) throw new StoreError(pRes.error!, 400);
        grossMg = gRes.value;
        fineMg = computeFineMg(grossMg, pRes.value);
        if (fineMg <= 0n) throw new StoreError('Fine silver cannot round to 0.000 g.', 400);
      } else {
        const aRes = parseRupeesToPaise(input.amount, { fieldName: 'Amount (₹)' });
        if (!aRes.ok || aRes.value <= 0n) throw new StoreError(aRes.error || 'Amount must be positive.', 400);
        if (!input.paymentMode || !PAYMENT_MODES.includes(input.paymentMode)) throw new StoreError('Select a payment mode.', 400);
        amountPaise = aRes.value;
        mode = input.paymentMode;
      }

      const type: TransactionType = input.direction === 'inward' ? 'advance_deposit' : 'advance_payment';
      const { seqNumber, reference } = this.nextRef(type);
      const now = new Date().toISOString();
      const tx: TransactionRecord = {
        id: uid('tx'),
        reference,
        seqNumber,
        type,
        businessDate: input.businessDate,
        createdAt: now,
        location: input.location,
        partyId: party.id,
        partySnapshot: this.buildPartySnapshot(party),
        companySnapshot: this.buildCompanySnapshot(),
        remarks,
        paymentMode: mode,
        advanceKind: input.advanceKind,
        settlementMethod: null,
        grossMg: grossMg.toString(),
        packetTotalMg: '0',
        totalActualMg: grossMg.toString(),
        unpricedActualMg: '0',
        unpricedFineMg: '0',
        fineMg: fineMg.toString(),
        physicalFineInMg: input.direction === 'inward' ? fineMg.toString() : '0',
        physicalFineOutMg: input.direction === 'outward' ? fineMg.toString() : '0',
        silverAmountPaise: '0',
        makingChargesPaise: input.advanceKind === 'making_charges' ? amountPaise.toString() : '0',
        pieceAmountPaise: '0',
        courierPaise: '0',
        pricedSilverPaidPaise: '0',
        rateCutAmountPaise: '0',
        rateCutRateScaled: '0',
        rateCutWeightMg: '0',
        cashInPaise: input.direction === 'inward' ? amountPaise.toString() : '0',
        cashOutPaise: input.direction === 'outward' ? amountPaise.toString() : '0',
        totalAmountPaise: amountPaise.toString(),
        totalQty: 0,
        linkedInvoiceId: null,
        linkedInvoiceRef: null,
        reasonForExpense: null,
        reversedByTxId: null,
        reversalOfTxId: null,
        reversalReason: null,
        isReversal: false,
        actorUserId: actor.id,
        actorName: actor.fullName,
        idempotencyKey: input.idempotencyKey,
        lines: [],
        allocationNote: null,
      };
      this.transactions.push(tx);
      this.idempotency.set(input.idempotencyKey, { key: input.idempotencyKey, payloadHash: pHash, result: tx, createdAt: now });
      this.appendAudit(actor, TRANSACTION_META[type].meaning, tx.reference, tx.location, remarks, party.name);
      this.bumpRevision();
      return tx;
    });
  }

  async postSettlementPayment(
    actor: UserAccount,
    input: {
      idempotencyKey: string;
      direction: 'inward' | 'outward';
      settlementMethod: 'physical_silver' | 'cash_against_silver';
      businessDate: string;
      partyId: string;
      location: PhysicalLocation;
      remarks?: string;
      // Physical silver fields
      grossGrams?: string;
      purity?: string;
      // Cash fields
      paymentMode?: PaymentMode;
      totalAmount?: string;
      pricedSilverAmount?: string;
      rateCutAmount?: string;
      ratePerGram?: string;
      makingAmount?: string;
      pieceAmount?: string;
      courierAmount?: string;
      linkedInvoiceId?: string | null;
    }
  ): Promise<TransactionRecord> {
    const pHash = hashPayload({ op: 'settlement', ...input });
    return this.withLock(() => {
      const replay = this.checkIdempotency(input.idempotencyKey, pHash);
      if (replay) return replay;

      if (!isValidDateStr(input.businessDate)) throw new StoreError('Invalid business date.', 400);
      if (input.location !== 'Showroom' && input.location !== 'Warehouse') throw new StoreError('Invalid location.', 400);
      const party = this.customers.find((c) => c.id === input.partyId);
      if (!party) throw new StoreError('Select a valid customer / party.', 400);
      const remarks = String(input.remarks || '').trim();
      if (remarks.length > 300) throw new StoreError('Remarks cannot exceed 300 characters.', 400);

      let grossMg = 0n;
      let fineMg = 0n;
      let makingPaise = 0n;
      let piecePaise = 0n;
      let courierPaise = 0n;
      let pricedPaise = 0n;
      let rateCutPaise = 0n;
      let rateScaled = 0n;
      let rateCutWeightMg = 0n;
      let cashTotalPaise = 0n;
      let mode: PaymentMode | null = null;
      let type: TransactionType;

      if (input.settlementMethod === 'physical_silver') {
        type = input.direction === 'inward' ? 'physical_silver_received' : 'physical_silver_given';
        const gRes = parseGramsToMg(input.grossGrams, { allowEmpty: true, fieldName: 'Gross weight (g)' });
        if (!gRes.ok) throw new StoreError(gRes.error!, 400);
        grossMg = gRes.value;
        if (grossMg > 0n) {
          const pRes = parsePurityToMilli(input.purity, { allowEmpty: true, fieldName: 'Purity (%)' });
          if (!pRes.ok) throw new StoreError(pRes.error!, 400);
          fineMg = computeFineMg(grossMg, pRes.value);
          if (fineMg <= 0n) throw new StoreError('Fine silver cannot round to 0.000 g.', 400);
        }
        const mRes = parseRupeesToPaise(input.makingAmount, { allowEmpty: true, fieldName: 'Making charges' });
        const cRes = parseRupeesToPaise(input.courierAmount, { allowEmpty: true, fieldName: 'Courier charges' });
        const pcRes = parseRupeesToPaise(input.pieceAmount, { allowEmpty: true, fieldName: 'Per-piece amount' });
        if (!mRes.ok) throw new StoreError(mRes.error!, 400);
        if (!cRes.ok) throw new StoreError(cRes.error!, 400);
        if (!pcRes.ok) throw new StoreError(pcRes.error!, 400);
        makingPaise = mRes.value;
        courierPaise = cRes.value;
        piecePaise = pcRes.value;
        cashTotalPaise = makingPaise + courierPaise + piecePaise;
        if (grossMg === 0n && cashTotalPaise === 0n) {
          throw new StoreError('Enter silver weight or a cash amount to save.', 400);
        }
        if (cashTotalPaise > 0n) {
          if (!input.paymentMode || !PAYMENT_MODES.includes(input.paymentMode)) {
            throw new StoreError('Select a payment mode for the cash component.', 400);
          }
          mode = input.paymentMode;
        }
      } else {
        type = input.direction === 'inward' ? 'cash_against_silver_received' : 'cash_against_silver_paid';
        if (!input.paymentMode || !PAYMENT_MODES.includes(input.paymentMode)) {
          throw new StoreError('Select a payment mode.', 400);
        }
        mode = input.paymentMode;
        const split = validateCashAgainstSilverSplit({
          totalAmount: input.totalAmount || '',
          pricedSilverAmount: input.pricedSilverAmount || '',
          rateCutAmount: input.rateCutAmount || '',
          ratePerGram: input.ratePerGram || '',
          makingAmount: input.makingAmount || '',
          pieceAmount: input.pieceAmount || '',
          courierAmount: input.courierAmount || '',
        });
        if (!split.ok) throw new StoreError(split.error || 'Invalid split.', 400);
        cashTotalPaise = split.totalPaise;
        pricedPaise = split.pricedPaise;
        rateCutPaise = split.rateCutPaise;
        rateScaled = split.rateScaled;
        rateCutWeightMg = split.rateCutWeightMg;
        makingPaise = split.makingPaise;
        piecePaise = split.piecePaise;
        courierPaise = split.courierPaise;
      }

      const linkedTx = input.linkedInvoiceId ? this.transactions.find((t) => t.id === input.linkedInvoiceId) : null;
      const { seqNumber, reference } = this.nextRef(type);
      const now = new Date().toISOString();
      const tx: TransactionRecord = {
        id: uid('tx'),
        reference,
        seqNumber,
        type,
        businessDate: input.businessDate,
        createdAt: now,
        location: input.location,
        partyId: party.id,
        partySnapshot: this.buildPartySnapshot(party),
        companySnapshot: this.buildCompanySnapshot(),
        remarks,
        paymentMode: mode,
        advanceKind: null,
        settlementMethod: input.settlementMethod,
        grossMg: grossMg.toString(),
        packetTotalMg: '0',
        totalActualMg: grossMg.toString(),
        unpricedActualMg: '0',
        unpricedFineMg: '0',
        fineMg: fineMg.toString(),
        physicalFineInMg: type === 'physical_silver_received' ? fineMg.toString() : '0',
        physicalFineOutMg: type === 'physical_silver_given' ? fineMg.toString() : '0',
        silverAmountPaise: (pricedPaise + rateCutPaise).toString(),
        makingChargesPaise: makingPaise.toString(),
        pieceAmountPaise: piecePaise.toString(),
        courierPaise: courierPaise.toString(),
        pricedSilverPaidPaise: pricedPaise.toString(),
        rateCutAmountPaise: rateCutPaise.toString(),
        rateCutRateScaled: rateScaled.toString(),
        rateCutWeightMg: rateCutWeightMg.toString(),
        cashInPaise: input.direction === 'inward' ? cashTotalPaise.toString() : '0',
        cashOutPaise: input.direction === 'outward' ? cashTotalPaise.toString() : '0',
        totalAmountPaise: cashTotalPaise.toString(),
        totalQty: 0,
        linkedInvoiceId: linkedTx?.id || null,
        linkedInvoiceRef: linkedTx?.reference || null,
        reasonForExpense: null,
        reversedByTxId: null,
        reversalOfTxId: null,
        reversalReason: null,
        isReversal: false,
        actorUserId: actor.id,
        actorName: actor.fullName,
        idempotencyKey: input.idempotencyKey,
        lines: [],
        allocationNote: null,
      };

      this.transactions.push(tx);
      this.idempotency.set(input.idempotencyKey, { key: input.idempotencyKey, payloadHash: pHash, result: tx, createdAt: now });
      this.appendAudit(actor, TRANSACTION_META[type].meaning, tx.reference, tx.location, remarks, party.name);
      this.bumpRevision();
      return tx;
    });
  }

  async postDirectPayment(
    actor: UserAccount,
    input: {
      idempotencyKey: string;
      transactionType:
        | 'making_received'
        | 'making_transferred'
        | 'pure_silver_return'
        | 'piece_received'
        | 'piece_transferred';
      businessDate: string;
      partyId: string;
      location: PhysicalLocation;
      amount?: string;
      paymentMode?: PaymentMode;
      grossGrams?: string;
      purity?: string;
      remarks?: string;
      allocationNote?: string;
    }
  ): Promise<TransactionRecord> {
    const pHash = hashPayload({ op: 'direct_payment', ...input });
    return this.withLock(() => {
      const replay = this.checkIdempotency(input.idempotencyKey, pHash);
      if (replay) return replay;

      if (!isValidDateStr(input.businessDate)) throw new StoreError('Invalid business date.', 400);
      if (input.location !== 'Showroom' && input.location !== 'Warehouse') throw new StoreError('Invalid location.', 400);
      const party = this.customers.find((c) => c.id === input.partyId);
      if (!party) throw new StoreError('Select a valid customer / party.', 400);
      const remarks = String(input.remarks || '').trim();

      let grossMg = 0n;
      let fineMg = 0n;
      let amountPaise = 0n;
      let mode: PaymentMode | null = null;
      const isInward = input.transactionType === 'making_received' || input.transactionType === 'piece_received';

      if (input.transactionType === 'pure_silver_return') {
        const gRes = parseGramsToMg(input.grossGrams, { fieldName: 'Gross weight (g)' });
        if (!gRes.ok || gRes.value <= 0n) throw new StoreError(gRes.error || 'Gross weight must be positive.', 400);
        const pRes = parsePurityToMilli(input.purity, { allowEmpty: true, fieldName: 'Purity (%)' });
        if (!pRes.ok) throw new StoreError(pRes.error!, 400);
        grossMg = gRes.value;
        fineMg = computeFineMg(grossMg, pRes.value);
        if (fineMg <= 0n) throw new StoreError('Fine silver cannot round to 0.000 g.', 400);

        const bal = computePartyBalance(this.transactions, party.id, {
          asOfDate: input.businessDate,
          locationScope: input.location,
        });
        const partyFineBal = toBigInt(bal.fineMg);
        const needsNote = partyFineBal >= 0n || -partyFineBal < fineMg;
        const allocNote = String(input.allocationNote || '').trim();
        if (needsNote && !allocNote) {
          throw new StoreError(
            'This party does not have enough matching silver credit / advance received at this location. Add an explanation note to proceed.',
            400,
            { allocationNote: 'Required when no matching silver credit exists' }
          );
        }
      } else {
        const aRes = parseRupeesToPaise(input.amount, { fieldName: 'Amount (₹)' });
        if (!aRes.ok || aRes.value <= 0n) throw new StoreError(aRes.error || 'Amount must be positive.', 400);
        if (!input.paymentMode || !PAYMENT_MODES.includes(input.paymentMode)) throw new StoreError('Select a payment mode.', 400);
        amountPaise = aRes.value;
        mode = input.paymentMode;
      }

      const { seqNumber, reference } = this.nextRef(input.transactionType);
      const now = new Date().toISOString();
      const tx: TransactionRecord = {
        id: uid('tx'),
        reference,
        seqNumber,
        type: input.transactionType,
        businessDate: input.businessDate,
        createdAt: now,
        location: input.location,
        partyId: party.id,
        partySnapshot: this.buildPartySnapshot(party),
        companySnapshot: this.buildCompanySnapshot(),
        remarks,
        paymentMode: mode,
        advanceKind: null,
        settlementMethod: null,
        grossMg: grossMg.toString(),
        packetTotalMg: '0',
        totalActualMg: grossMg.toString(),
        unpricedActualMg: '0',
        unpricedFineMg: '0',
        fineMg: fineMg.toString(),
        physicalFineInMg: '0',
        physicalFineOutMg: input.transactionType === 'pure_silver_return' ? fineMg.toString() : '0',
        silverAmountPaise: '0',
        makingChargesPaise:
          input.transactionType === 'making_received' || input.transactionType === 'making_transferred'
            ? amountPaise.toString()
            : '0',
        pieceAmountPaise:
          input.transactionType === 'piece_received' || input.transactionType === 'piece_transferred'
            ? amountPaise.toString()
            : '0',
        courierPaise: '0',
        pricedSilverPaidPaise: '0',
        rateCutAmountPaise: '0',
        rateCutRateScaled: '0',
        rateCutWeightMg: '0',
        cashInPaise: isInward ? amountPaise.toString() : '0',
        cashOutPaise: !isInward && input.transactionType !== 'pure_silver_return' ? amountPaise.toString() : '0',
        totalAmountPaise: amountPaise.toString(),
        totalQty: 0,
        linkedInvoiceId: null,
        linkedInvoiceRef: null,
        reasonForExpense: null,
        reversedByTxId: null,
        reversalOfTxId: null,
        reversalReason: null,
        isReversal: false,
        actorUserId: actor.id,
        actorName: actor.fullName,
        idempotencyKey: input.idempotencyKey,
        lines: [],
        allocationNote: input.allocationNote ? String(input.allocationNote).trim() : null,
      };
      this.transactions.push(tx);
      this.idempotency.set(input.idempotencyKey, { key: input.idempotencyKey, payloadHash: pHash, result: tx, createdAt: now });
      this.appendAudit(actor, TRANSACTION_META[input.transactionType].meaning, tx.reference, tx.location, remarks, party.name);
      this.bumpRevision();
      return tx;
    });
  }

  async postExpense(
    actor: UserAccount,
    input: {
      idempotencyKey: string;
      businessDate: string;
      location: PhysicalLocation;
      amount: string;
      paymentMode: PaymentMode;
      reason: string;
      remarks?: string;
    }
  ): Promise<TransactionRecord> {
    const pHash = hashPayload({ op: 'expense', ...input });
    return this.withLock(() => {
      const replay = this.checkIdempotency(input.idempotencyKey, pHash);
      if (replay) return replay;

      if (!isValidDateStr(input.businessDate)) throw new StoreError('Invalid business date.', 400);
      if (input.location !== 'Showroom' && input.location !== 'Warehouse') throw new StoreError('Invalid location.', 400);
      const aRes = parseRupeesToPaise(input.amount, { fieldName: 'Expense amount (₹)' });
      if (!aRes.ok || aRes.value <= 0n) throw new StoreError(aRes.error || 'Expense amount must be positive.', 400);
      if (!PAYMENT_MODES.includes(input.paymentMode)) throw new StoreError('Select a payment mode.', 400);
      const reason = String(input.reason || '').trim();
      if (!reason) throw new StoreError('Reason for expense is required.', 400);

      const { seqNumber, reference } = this.nextRef('expense');
      const now = new Date().toISOString();
      const tx: TransactionRecord = {
        id: uid('tx'),
        reference,
        seqNumber,
        type: 'expense',
        businessDate: input.businessDate,
        createdAt: now,
        location: input.location,
        partyId: null,
        partySnapshot: null,
        companySnapshot: this.buildCompanySnapshot(),
        remarks: String(input.remarks || '').trim(),
        paymentMode: input.paymentMode,
        advanceKind: null,
        settlementMethod: null,
        grossMg: '0',
        packetTotalMg: '0',
        totalActualMg: '0',
        unpricedActualMg: '0',
        unpricedFineMg: '0',
        fineMg: '0',
        physicalFineInMg: '0',
        physicalFineOutMg: '0',
        silverAmountPaise: '0',
        makingChargesPaise: '0',
        pieceAmountPaise: '0',
        courierPaise: '0',
        pricedSilverPaidPaise: '0',
        rateCutAmountPaise: '0',
        rateCutRateScaled: '0',
        rateCutWeightMg: '0',
        cashInPaise: '0',
        cashOutPaise: aRes.value.toString(),
        totalAmountPaise: aRes.value.toString(),
        totalQty: 0,
        linkedInvoiceId: null,
        linkedInvoiceRef: null,
        reasonForExpense: reason,
        reversedByTxId: null,
        reversalOfTxId: null,
        reversalReason: null,
        isReversal: false,
        actorUserId: actor.id,
        actorName: actor.fullName,
        idempotencyKey: input.idempotencyKey,
        lines: [],
        allocationNote: null,
      };
      this.transactions.push(tx);
      this.idempotency.set(input.idempotencyKey, { key: input.idempotencyKey, payloadHash: pHash, result: tx, createdAt: now });
      this.appendAudit(actor, 'Expense', tx.reference, tx.location, reason);
      this.bumpRevision();
      return tx;
    });
  }

  /**
   * Owner-authorised compensating reversal (posted entries are immutable!).
   * Revalidates downstream chronological stock before committing.
   */
  async reverseTransaction(actor: UserAccount, txId: string, reason: string): Promise<TransactionRecord> {
    return this.withLock(() => {
      if (!actor.isOwner) throw new StoreError('Only the owner can reverse a posted transaction.', 403);
      const cleanReason = String(reason || '').trim();
      if (!cleanReason) throw new StoreError('A reason is required to reverse a posted entry.', 400);
      const original = this.transactions.find((t) => t.id === txId);
      if (!original) throw new StoreError('Transaction not found.', 404);
      if (original.isReversal) throw new StoreError('Cannot reverse a reversal entry.', 400);
      if (original.reversedByTxId) throw new StoreError(`Transaction ${original.reference} is already reversed.`, 409);

      const { seqNumber, reference } = this.nextRef(original.type);
      const now = new Date().toISOString();
      const revTx: TransactionRecord = {
        ...original,
        id: uid('tx'),
        reference: `REV-${reference}`,
        seqNumber,
        createdAt: now,
        isReversal: true,
        reversalOfTxId: original.id,
        reversalReason: cleanReason,
        reversedByTxId: null,
        actorUserId: actor.id,
        actorName: actor.fullName,
        idempotencyKey: `rev_${original.id}`,
        remarks: `Reversal of ${original.reference}: ${cleanReason}`,
      };

      const affected = new Set(original.lines.map((l) => l.itemId).filter(Boolean));
      if (affected.size > 0) {
        const stockCheck = validateChronologicalStock([...this.transactions, revTx], this.items, affected);
        if (!stockCheck.ok) {
          this.txSeq -= 1;
          throw new StoreError(stockCheck.error || 'Reversal would create negative stock.', 400);
        }
      }

      original.reversedByTxId = revTx.id;
      this.transactions.push(revTx);
      this.appendAudit(actor, `Reversed ${original.reference}`, revTx.reference, revTx.location, cleanReason);
      this.bumpRevision();
      return revTx;
    });
  }
}

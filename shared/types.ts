export type PhysicalLocation = 'Showroom' | 'Warehouse';
export type LocationScope = 'All locations' | PhysicalLocation;

export type BillingMethod = 'By weight' | 'Per piece';

export type PaymentMode = 'Cash' | 'UPI' | 'Bank transfer' | 'Card' | 'Cheque';

export type ModuleKey =
  | 'Dashboard'
  | 'Inwards'
  | 'Outwards'
  | 'Payments'
  | 'Stock'
  | 'Masters'
  | 'Customer ledger'
  | 'Registers'
  | 'Reports'
  | 'Settings';

export type TransactionType =
  | 'jewellery_sale'
  | 'jewellery_purchase'
  | 'physical_silver_received'
  | 'physical_silver_given'
  | 'cash_against_silver_received'
  | 'cash_against_silver_paid'
  | 'advance_deposit'
  | 'advance_payment'
  | 'making_received'
  | 'making_transferred'
  | 'piece_received'
  | 'piece_transferred'
  | 'pure_silver_return'
  | 'expense';

export type RefPrefix = 'OUT' | 'IN' | 'RCV' | 'PAY' | 'ADV' | 'RET' | 'EXP';

export interface CompanyProfile {
  companyName: string;
  mobile: string;
  email: string;
  website: string;
  gstin: string;
  pan: string;
  address: string;
  invoiceNote: string;
  logoDataUrl: string | null;
  logoMime: string | null;
  logoVersion: number;
  logoUpdatedAt: string | null;
  version: number;
  updatedAt: string | null;
}

export interface Customer {
  id: string;
  code: string; // C-101
  name: string;
  mobile: string;
  email: string;
  city: string;
  gstin: string;
  address: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface StaffMember {
  id: string;
  code: string; // ST-101
  fullName: string;
  mobile: string;
  email: string;
  designation: string;
  location: PhysicalLocation;
  address: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface ItemMaster {
  id: string;
  code: string; // user-defined uppercase code max 30 chars
  itemIdCode: string; // I-101
  name: string;
  category: string;
  defaultBillingMethod: BillingMethod;
  codeLocked: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface PacketPreset {
  id: string;
  code: string; // PK-101
  name: string;
  weightMg: string; // exact integer mg as string
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface UserAccount {
  id: string;
  code: string; // U-101
  fullName: string;
  email: string;
  role: 'Owner' | 'Staff' | 'Accountant';
  status: 'Active' | 'Inactive';
  modules: ModuleKey[];
  isOwner: boolean;
  mfaEnabled: boolean;
  provisioned: boolean; // distinguishes real Auth account vs staff directory
  createdAt: string;
  updatedAt: string;
}

export interface ApprovedDevice {
  id: string;
  label: string;
  userId: string;
  userEmail: string;
  createdAt: string;
  lastActiveAt: string;
  revokedAt: string | null;
  current?: boolean;
}

export interface SecuritySettings {
  approvedDeviceMode: boolean;
  maxApprovedDevices: number;
  ownerOnlyMode: boolean;
  mfaRequired: boolean;
}

export interface UserPreferences {
  pinnedShortcutIds: string[];
  shortcutKeys: Record<string, string>; // actionId -> e.g. "Alt+S"
  updatedAt: string | null;
}

export interface InvoiceLinePacket {
  id: string;
  presetId: string | null;
  presetName: string | null; // null or manual -> printed as "Packet"
  weightEachMg: string;
  count: number;
  totalMg: string;
}

export interface InvoiceLine {
  id: string;
  lineOrder: number;
  itemId: string;
  itemCode: string;
  itemName: string;
  categorySnapshot: string;
  qty: number;
  billingMethod: BillingMethod;
  // By weight fields (exact integer strings)
  grossMg: string;
  packetTotalMg: string;
  actualMg: string;
  purityMilli: string;
  fineMg: string;
  silverRateScaled: string; // 0 means blank/unpriced (gram-based)
  silverRateEntered: boolean;
  silverGrossPaise: string;
  silverDiscountPaise: string;
  silverAmountPaise: string;
  makingRateScaled: string;
  makingGrossPaise: string;
  makingDiscountPaise: string;
  makingAmountPaise: string;
  // Per piece fields
  unitPricePaise: string;
  pieceAmountPaise: string;
  // Physical tracking when selling a weighed item per piece
  physicalLotId: string | null;
  physicalActualMg: string;
  physicalFineMg: string;
  lineTotalPaise: string;
  packets: InvoiceLinePacket[];
}

export interface PartySnapshot {
  id: string;
  code: string;
  name: string;
  mobile: string;
  email: string;
  city: string;
  gstin: string;
  address: string;
}

export interface CompanySnapshot {
  companyName: string;
  mobile: string;
  email: string;
  website: string;
  gstin: string;
  pan: string;
  address: string;
  invoiceNote: string;
  logoVersion: number;
  logoDataUrl: string | null;
}

export interface TransactionRecord {
  id: string;
  reference: string; // OUT-1001, IN-1002, etc.
  seqNumber: number;
  type: TransactionType;
  businessDate: string; // YYYY-MM-DD (IST)
  createdAt: string; // ISO server timestamp
  location: PhysicalLocation;
  partyId: string | null;
  partySnapshot: PartySnapshot | null;
  companySnapshot: CompanySnapshot;
  remarks: string;
  paymentMode: PaymentMode | null;
  advanceKind: 'silver_metal' | 'making_charges' | null;
  settlementMethod: 'physical_silver' | 'cash_against_silver' | null;
  // Totals (exact integer strings)
  grossMg: string;
  packetTotalMg: string;
  totalActualMg: string; // billed actual silver on weighted lines
  unpricedActualMg: string; // actual silver on lines without positive silver rate
  unpricedFineMg: string; // fine silver on lines without positive silver rate
  fineMg: string; // fine silver for billed weighted lines or physical payment/return/advance
  physicalFineInMg: string;
  physicalFineOutMg: string;
  silverAmountPaise: string; // priced silver amount on invoice, or silver component of cash payment
  makingChargesPaise: string;
  pieceAmountPaise: string;
  courierPaise: string;
  pricedSilverPaidPaise: string; // direct settlement of already-priced silver (NO new rate cut!)
  rateCutAmountPaise: string; // genuine cash-against-silver rate cut amount
  rateCutRateScaled: string; // agreed rate per fine gram
  rateCutWeightMg: string; // fine grams cut (no physical stock effect)
  cashInPaise: string;
  cashOutPaise: string;
  totalAmountPaise: string;
  totalQty: number;
  // Optional party balance snapshot at time of posting (or calculated live)
  linkedInvoiceId: string | null;
  linkedInvoiceRef: string | null;
  reasonForExpense: string | null;
  // Reversal fields (posted entries are immutable)
  reversedByTxId: string | null;
  reversalOfTxId: string | null;
  reversalReason: string | null;
  isReversal: boolean;
  // Metadata
  actorUserId: string;
  actorName: string;
  idempotencyKey: string;
  lines: InvoiceLine[];
  // Allocation notes for excess/advance or return
  allocationNote: string | null;
  // Computed live for display when needed
  partyAfterBalance?: PartyBalanceBreakdown;
}

export interface AuditEvent {
  id: string;
  timestamp: string;
  businessDate: string;
  actorUserId: string;
  actorName: string;
  action: string;
  recordRef: string;
  location: string;
  reason: string;
  details: string;
}

export interface PartyBalanceBreakdown {
  partyId: string;
  /** Positive = party owes shop (To collect, red). Negative = shop owes party (To pay / Advance, see split). */
  fineMg: string;
  silverAmountPaise: string; // Fixed-price silver dues
  makingPaise: string;
  piecePaise: string;
  // Detailed bucket breakdown (positive magnitudes)
  advanceReceivedFineMg: string;
  advancePaidFineMg: string;
  advanceReceivedMakingPaise: string;
  advancePaidMakingPaise: string;
  advanceReceivedSilverPaise: string;
  advancePaidSilverPaise: string;
  advanceReceivedPiecePaise: string;
  advancePaidPiecePaise: string;
  entriesCount: number;
}

export interface PartyLedgerEntryRow {
  txId: string;
  reference: string;
  businessDate: string;
  createdAt: string;
  type: TransactionType;
  location: PhysicalLocation;
  fineChangeMg: string; // + increases customer owes shop, - reduces
  silverAmountChangePaise: string;
  makingChangePaise: string;
  pieceChangePaise: string;
  rateCutWeightMg: string;
  rateCutRateScaled: string;
  remarks: string;
  isReversal: boolean;
  reversedByTxId: string | null;
}

export interface StockLotSummary {
  lotId: string;
  itemId: string;
  itemCode: string;
  itemName: string;
  category: string;
  location: PhysicalLocation;
  sourceTxId: string;
  sourceRef: string;
  businessDate: string;
  qtyRemaining: number;
  actualMgRemaining: string;
  fineMgRemaining: string;
  originalQty: number;
  originalActualMg: string;
  originalFineMg: string;
  originallyWeighed: boolean;
}

export interface StockItemSummary {
  itemId: string;
  itemCode: string;
  itemName: string;
  category: string;
  defaultBillingMethod: BillingMethod;
  qty: number;
  actualMg: string;
  fineMg: string;
  showroom: { qty: number; actualMg: string; fineMg: string };
  warehouse: { qty: number; actualMg: string; fineMg: string };
  lots: StockLotSummary[];
}

export interface RegisterRow {
  txId: string;
  reference: string;
  businessDate: string;
  createdAt: string;
  location: PhysicalLocation;
  partyOrReason: string;
  movementLabel: string;
  paymentMode: PaymentMode | null;
  inVal: string; // mg or paise
  outVal: string; // mg or paise
  runningBalance: string; // mg or paise
  type: TransactionType;
  isReversal: boolean;
}

export interface RateCutRow {
  txId: string;
  reference: string;
  businessDate: string;
  createdAt: string;
  location: PhysicalLocation;
  partyOrReason: string;
  rateScaled: string;
  cutsInMg: string;
  cutsPaidMg: string;
  netPendingMg: string;
  type: TransactionType;
}

export type SyncStatus =
  | 'connected'
  | 'synced'
  | 'saving'
  | 'new_changes'
  | 'retrying'
  | 'sync_paused'
  | 'preview';

export interface WorkspaceState {
  mode: 'supabase' | 'local_preview';
  workspaceId: string;
  workspaceName: string;
  projectHost: string | null;
  revision: number;
  lastSyncAt: string | null;
  currentUser: UserAccount;
  security: SecuritySettings;
  profile: CompanyProfile;
  preferences: UserPreferences;
  customers: Customer[];
  staff: StaffMember[];
  items: ItemMaster[];
  packets: PacketPreset[];
  users: UserAccount[];
  devices: ApprovedDevice[];
  transactions: TransactionRecord[];
  auditEvents: AuditEvent[];
  whatsappStatuses?: Record<string, InvoiceWhatsAppStatusSummary>;
  dbSyncReady?: boolean;
  dbSyncState?: SupabaseDbSyncState;
  dbSyncMessage?: string;
}

export type WhatsAppModeType = 'test' | 'live';
export type WhatsAppDeliveryStatusType = 'sent' | 'delivered' | 'read' | 'failed';
export type WhatsAppJobStatusType =
  | 'pending'
  | 'preview'
  | 'accepted'
  | 'rejected'
  | 'duplicate_attempt'
  | 'unconfirmed'
  | 'cancelled'
  | 'needs_staff_review';

export interface InvoiceWhatsAppStatusSummary {
  invoiceId: string;
  invoiceNumber: string;
  environment: WhatsAppModeType;
  status: WhatsAppJobStatusType;
  deliveryStatus: WhatsAppDeliveryStatusType | null;
  deliveryStatusAt: string | null;
  deliveryErrorCode: string | null;
  providerMessageId: string | null;
  reconciliationRequired: boolean;
  reconciliationNote: string;
  staffReviewReason: string;
  lastErrorCode: string | null;
  attempts: number;
  updatedAt: string;
}

export interface WhatsAppRuntimeSettings {
  automationEnabled: boolean;
  mode: WhatsAppModeType;
  autoInvoiceSending: boolean;
  autoCustomerReply: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface WhatsAppEnvCheckItem {
  key: string;
  label: string;
  configured: boolean;
  detail: string;
}

export interface WhatsAppCustomerConsentRow {
  customerId: string;
  customerCode: string;
  customerName: string;
  registeredMobile: string;
  whatsappNumber: string;
  phoneVerified: boolean;
  whatsappOptIn: boolean;
  optedOut: boolean;
  authorized: boolean;
  botPaused: boolean;
  botPausedReason: string;
  activeSessionUntil: string | null;
  updatedAt: string | null;
}

export interface WhatsAppMessageLogRow {
  id: string;
  direction: 'inbound' | 'outbound';
  mode: WhatsAppModeType;
  event: string;
  reference: string;
  maskedPhone: string;
  status: string;
  errorCode: string | null;
  reconciliationRequired: boolean;
  timestamp: string;
}

export interface WhatsAppFailedLogRow {
  id: string;
  source: 'dispatch' | 'delivery' | 'test';
  mode: WhatsAppModeType;
  reference: string;
  maskedPhone: string;
  status: string;
  errorCode: string;
  reconciliationRequired: boolean;
  note: string;
  timestamp: string;
}

export interface WhatsAppStaffTaskRow {
  id: string;
  mode: WhatsAppModeType;
  customerId: string | null;
  customerName: string | null;
  whatsappNumber: string;
  reason: 'human_handoff' | 'invoice_review';
  invoiceId: string | null;
  invoiceNumber: string | null;
  notes: string;
  status: 'open' | 'in_progress' | 'resolved';
  createdAt: string;
  resolvedAt: string | null;
}

export interface WhatsAppSettingsSnapshot {
  statusLabel: 'Not configured' | 'Disabled' | 'Env send gate off' | 'Test mode ready' | 'Live mode ready' | 'Error';
  statusTone: 'neutral' | 'amber' | 'green' | 'red';
  envSendEnabled: boolean;
  allRequiredConfigured: boolean;
  lastSuccessfulConnectionAt: string | null;
  lastConnectionError: string | null;
  n8nAllowedHosts: string[];
  pdfAllowedHosts: string[];
  phoneMappingCount: number;
  settings: WhatsAppRuntimeSettings;
  envChecks: WhatsAppEnvCheckItem[];
  consents: WhatsAppCustomerConsentRow[];
  deliveries: InvoiceWhatsAppStatusSummary[];
  messageHistory: WhatsAppMessageLogRow[];
  failedLogs: WhatsAppFailedLogRow[];
  staffTasks: WhatsAppStaffTaskRow[];
}

export type SupabaseDbSyncState =
  | 'live_db_sync'
  | 'tables_missing'
  | 'needs_service_key'
  | 'connection_error'
  | 'not_connected';

export interface SupabaseConnectionStatus {
  connected: boolean;
  source: 'saved' | 'env' | 'none';
  projectUrl: string | null;
  projectHost: string | null;
  publishableKeyConfigured: boolean;
  serviceRoleKeyConfigured: boolean;
  connectedAt: string | null;
  lastCheckedAt: string | null;
  lastError: string | null;
  persistent: boolean;
  dbSyncReady: boolean;
  dbSyncState: SupabaseDbSyncState;
  dbSyncMessage: string;
  workspaceId: string | null;
}

export type SupabaseSqlScriptId =
  | '001_schema'
  | '002_rls'
  | '003_rpc'
  | '004_whatsapp'
  | '005_storage'
  | '006_owner_seed';

export interface SupabaseSqlScript {
  id: SupabaseSqlScriptId;
  step: number;
  title: string;
  shortLabel: string;
  filename: string;
  description: string;
  optional: boolean;
  sql: string;
}

export interface SupabaseSqlScriptsPayload {
  scripts: SupabaseSqlScript[];
  combinedCoreSql: string;
  appUrl: string;
  envTemplate: string;
}

export interface SessionInfo {
  configured: boolean;
  localPreviewAvailable: boolean;
  trialLoginAvailable: boolean;
  trialLoginId?: string;
  usingDefaultPassword: boolean;
  supabaseConnected: boolean;
  supabaseHost: string | null;
  supabaseSource: 'saved' | 'env' | 'none';
  authenticated: boolean;
  mode: 'supabase' | 'local_preview' | 'none';
  user: UserAccount | null;
  ownerOnlyMode: boolean;
  message?: string;
}

export type RouteId =
  | 'dashboard'
  | 'inwards'
  | 'outwards'
  | 'payments'
  | 'stock'
  | 'customers'
  | 'staff'
  | 'items'
  | 'packets'
  | 'customer-ledger'
  | 'silver-register'
  | 'cash-register'
  | 'daily-reports'
  | 'financial-reports'
  | 'rate-cut-report'
  | 'all-transactions'
  | 'shortcuts'
  | 'company-profile'
  | 'supabase'
  | 'whatsapp'
  | 'user-management'
  | 'audit-trails';

export interface RouteState {
  route: RouteId;
  tab?: string;
  partyId?: string;
  itemId?: string;
  openDialog?: 'add-customer' | 'add-item';
  txId?: string;
}

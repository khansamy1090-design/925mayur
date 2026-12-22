import type { ModuleKey, PaymentMode, RefPrefix, RouteId, TransactionType } from './types.ts';

export const LOCATIONS = ['Showroom', 'Warehouse'] as const;
export const LOCATION_SCOPES = ['All locations', 'Showroom', 'Warehouse'] as const;

export const PAYMENT_MODES: PaymentMode[] = ['Cash', 'UPI', 'Bank transfer', 'Card', 'Cheque'];

export const ALL_MODULES: ModuleKey[] = [
  'Dashboard',
  'Inwards',
  'Outwards',
  'Payments',
  'Stock',
  'Masters',
  'Customer ledger',
  'Registers',
  'Reports',
  'Settings',
];

export type ShortcutColorKey = 'blue' | 'green' | 'purple' | 'orange' | 'cyan' | 'pink' | 'grey';

export const SHORTCUT_COLORS: Record<ShortcutColorKey, { hex: string; from: string; to: string }> = {
  blue: { hex: '#2865fc', from: '#467cff', to: '#1e58ee' },
  green: { hex: '#08af80', from: '#1ac494', to: '#079970' },
  purple: { hex: '#8753f5', from: '#9b6cf8', to: '#733fe5' },
  orange: { hex: '#f48924', from: '#f99e42', to: '#e27410' },
  cyan: { hex: '#089cb6', from: '#1fb2cb', to: '#06859d' },
  pink: { hex: '#ec5381', from: '#f36d95', to: '#db3c6d' },
  grey: { hex: '#68768d', from: '#7d8ca3', to: '#56647b' },
};

export interface ShortcutActionDef {
  id: string;
  order: number;
  label: string;
  icon: string;
  color: ShortcutColorKey;
  defaultKeys: string | null;
  route: RouteId;
  tab?: string;
  openDialog?: 'add-customer' | 'add-item';
  requiredModule: ModuleKey;
}

/** Exactly 25 actions matching Section 04 order and specification. First 12 are pinned by default. */
export const SHORTCUT_ACTIONS: ShortcutActionDef[] = [
  { id: 'new-sale', order: 1, label: 'New sale', icon: 'ShoppingBag', color: 'blue', defaultKeys: 'Alt+S', route: 'outwards', tab: 'Jewellery / Bullion', requiredModule: 'Outwards' },
  { id: 'new-inward', order: 2, label: 'New inward', icon: 'PackagePlus', color: 'green', defaultKeys: 'Alt+I', route: 'inwards', tab: 'Jewellery / Bullion', requiredModule: 'Inwards' },
  { id: 'payment-in', order: 3, label: 'Payment in', icon: 'BanknoteArrowDown', color: 'purple', defaultKeys: 'Alt+R', route: 'inwards', tab: 'Payment', requiredModule: 'Inwards' },
  { id: 'payment-out', order: 4, label: 'Payment out', icon: 'BanknoteArrowUp', color: 'orange', defaultKeys: 'Alt+P', route: 'outwards', tab: 'Payment', requiredModule: 'Outwards' },
  { id: 'add-expense', order: 5, label: 'Add expense', icon: 'ReceiptText', color: 'pink', defaultKeys: 'Alt+E', route: 'payments', tab: 'Expense', requiredModule: 'Payments' },
  { id: 'add-customer', order: 6, label: 'Add customer', icon: 'UserRoundPlus', color: 'cyan', defaultKeys: 'Alt+C', route: 'customers', openDialog: 'add-customer', requiredModule: 'Masters' },
  { id: 'view-stock', order: 7, label: 'View stock', icon: 'Boxes', color: 'blue', defaultKeys: null, route: 'stock', requiredModule: 'Stock' },
  { id: 'customer-ledger', order: 8, label: 'Customer ledger', icon: 'BookUser', color: 'purple', defaultKeys: null, route: 'customer-ledger', requiredModule: 'Customer ledger' },
  { id: 'silver-register', order: 9, label: 'Silver register', icon: 'Coins', color: 'purple', defaultKeys: null, route: 'silver-register', requiredModule: 'Registers' },
  { id: 'cash-register', order: 10, label: 'Cash register', icon: 'WalletCards', color: 'green', defaultKeys: null, route: 'cash-register', requiredModule: 'Registers' },
  { id: 'rate-cuts', order: 11, label: 'Rate cuts', icon: 'ChartSpline', color: 'orange', defaultKeys: null, route: 'rate-cut-report', requiredModule: 'Reports' },
  { id: 'daily-reports', order: 12, label: 'Daily reports', icon: 'FileText', color: 'blue', defaultKeys: null, route: 'daily-reports', requiredModule: 'Reports' },
  // Available initially (13–25)
  { id: 'advance-in', order: 13, label: 'Advance in', icon: 'HandCoins', color: 'green', defaultKeys: null, route: 'inwards', tab: 'Customer advance deposit', requiredModule: 'Inwards' },
  { id: 'advance-out', order: 14, label: 'Advance out', icon: 'Wallet', color: 'orange', defaultKeys: null, route: 'outwards', tab: 'Customer advance payment', requiredModule: 'Outwards' },
  { id: 'add-item', order: 15, label: 'Add item', icon: 'PackagePlus', color: 'cyan', defaultKeys: null, route: 'items', openDialog: 'add-item', requiredModule: 'Masters' },
  { id: 'all-transactions', order: 16, label: 'All transactions', icon: 'ReceiptIndianRupee', color: 'blue', defaultKeys: null, route: 'all-transactions', requiredModule: 'Reports' },
  { id: 'financial-reports', order: 17, label: 'Financial reports', icon: 'FileChartColumn', color: 'purple', defaultKeys: null, route: 'financial-reports', requiredModule: 'Reports' },
  { id: 'customers', order: 18, label: 'Customers', icon: 'Users', color: 'cyan', defaultKeys: null, route: 'customers', requiredModule: 'Masters' },
  { id: 'staff-master', order: 19, label: 'Staff master', icon: 'ContactRound', color: 'green', defaultKeys: null, route: 'staff', requiredModule: 'Masters' },
  { id: 'items', order: 20, label: 'Items', icon: 'Package', color: 'orange', defaultKeys: null, route: 'items', requiredModule: 'Masters' },
  { id: 'packets', order: 21, label: 'Packets', icon: 'Layers', color: 'purple', defaultKeys: null, route: 'packets', requiredModule: 'Masters' },
  { id: 'audit-trails', order: 22, label: 'Audit trails', icon: 'History', color: 'grey', defaultKeys: null, route: 'audit-trails', requiredModule: 'Settings' },
  { id: 'company-profile', order: 23, label: 'Company profile', icon: 'Building2', color: 'blue', defaultKeys: null, route: 'company-profile', requiredModule: 'Settings' },
  { id: 'user-management', order: 24, label: 'User management', icon: 'UserRoundCog', color: 'purple', defaultKeys: null, route: 'user-management', requiredModule: 'Settings' },
  { id: 'supabase', order: 25, label: 'Supabase', icon: 'Database', color: 'green', defaultKeys: null, route: 'supabase', requiredModule: 'Settings' },
];

export const DEFAULT_PINNED_IDS = SHORTCUT_ACTIONS.slice(0, 12).map((a) => a.id);

export const DEFAULT_SHORTCUT_KEYS: Record<string, string> = SHORTCUT_ACTIONS.reduce(
  (acc, a) => {
    if (a.defaultKeys) acc[a.id] = a.defaultKeys;
    return acc;
  },
  {} as Record<string, string>
);

export interface TransactionMeta {
  meaning: string;
  badge: string;
  prefix: RefPrefix;
  badgeColor: 'blue' | 'green' | 'orange' | 'purple';
  module: ModuleKey;
}

/** Reference map from Section 07 */
export const TRANSACTION_META: Record<TransactionType, TransactionMeta> = {
  jewellery_sale: { meaning: 'Jewellery sale', badge: 'Outward', prefix: 'OUT', badgeColor: 'blue', module: 'Outwards' },
  jewellery_purchase: { meaning: 'Jewellery purchase', badge: 'Inward', prefix: 'IN', badgeColor: 'green', module: 'Inwards' },
  physical_silver_received: { meaning: 'Physical silver received', badge: 'Payment in', prefix: 'RCV', badgeColor: 'green', module: 'Inwards' },
  physical_silver_given: { meaning: 'Physical silver given', badge: 'Payment out', prefix: 'PAY', badgeColor: 'orange', module: 'Outwards' },
  cash_against_silver_received: { meaning: 'Cash against silver received', badge: 'Payment in', prefix: 'RCV', badgeColor: 'green', module: 'Inwards' },
  cash_against_silver_paid: { meaning: 'Cash against silver paid', badge: 'Payment out', prefix: 'PAY', badgeColor: 'orange', module: 'Outwards' },
  advance_deposit: { meaning: 'Customer advance deposit', badge: 'Advance in', prefix: 'ADV', badgeColor: 'purple', module: 'Inwards' },
  advance_payment: { meaning: 'Customer advance payment', badge: 'Advance out', prefix: 'ADV', badgeColor: 'purple', module: 'Outwards' },
  making_received: { meaning: 'Making charges received', badge: 'Payment in', prefix: 'RCV', badgeColor: 'green', module: 'Payments' },
  making_transferred: { meaning: 'Making charges transferred', badge: 'Payment out', prefix: 'PAY', badgeColor: 'orange', module: 'Payments' },
  piece_received: { meaning: 'Per-piece payment received', badge: 'Payment in', prefix: 'RCV', badgeColor: 'green', module: 'Payments' },
  piece_transferred: { meaning: 'Per-piece payment transferred', badge: 'Payment out', prefix: 'PAY', badgeColor: 'orange', module: 'Payments' },
  pure_silver_return: { meaning: 'Pure silver return', badge: 'Silver return', prefix: 'RET', badgeColor: 'purple', module: 'Payments' },
  expense: { meaning: 'Expense', badge: 'Expense', prefix: 'EXP', badgeColor: 'orange', module: 'Payments' },
};

export interface NavItemDef {
  id: string;
  label: string;
  icon: string;
  route?: RouteId;
  module?: ModuleKey;
  children?: { id: RouteId; label: string; icon: string; module: ModuleKey }[];
}

export const NAV_GROUPS: { heading?: string; items: NavItemDef[] }[] = [
  {
    items: [
      { id: 'dashboard', label: 'Dashboard', icon: 'LayoutDashboard', route: 'dashboard', module: 'Dashboard' },
      { id: 'inwards', label: 'Inwards', icon: 'ArrowDownToLine', route: 'inwards', module: 'Inwards' },
      { id: 'outwards', label: 'Outwards', icon: 'ArrowUpFromLine', route: 'outwards', module: 'Outwards' },
      { id: 'payments', label: 'Payments', icon: 'Wallet', route: 'payments', module: 'Payments' },
      { id: 'stock', label: 'Stock', icon: 'Boxes', route: 'stock', module: 'Stock' },
    ],
  },
  {
    heading: 'Masters',
    items: [
      { id: 'customers', label: 'Customers', icon: 'Users', route: 'customers', module: 'Masters' },
      { id: 'staff', label: 'Staff master', icon: 'ContactRound', route: 'staff', module: 'Masters' },
      { id: 'items', label: 'Items', icon: 'Package', route: 'items', module: 'Masters' },
      { id: 'packets', label: 'Packets', icon: 'Layers', route: 'packets', module: 'Masters' },
    ],
  },
  {
    heading: 'Accounts',
    items: [
      { id: 'customer-ledger', label: 'Customer ledger', icon: 'BookUser', route: 'customer-ledger', module: 'Customer ledger' },
      { id: 'silver-register', label: 'Silver register', icon: 'Coins', route: 'silver-register', module: 'Registers' },
      { id: 'cash-register', label: 'Cash register', icon: 'WalletCards', route: 'cash-register', module: 'Registers' },
      {
        id: 'reports',
        label: 'Reports',
        icon: 'ChartColumnBig',
        module: 'Reports',
        children: [
          { id: 'daily-reports', label: 'Daily reports', icon: 'FileText', module: 'Reports' },
          { id: 'financial-reports', label: 'Financial reports', icon: 'FileChartColumn', module: 'Reports' },
          { id: 'rate-cut-report', label: 'Rate cut report', icon: 'ChartSpline', module: 'Reports' },
          { id: 'all-transactions', label: 'All transactions', icon: 'ReceiptText', module: 'Reports' },
        ],
      },
    ],
  },
];

export const BOTTOM_NAV_ITEMS: NavItemDef[] = [
  { id: 'shortcuts', label: 'Shortcuts', icon: 'Keyboard', route: 'shortcuts', module: 'Dashboard' },
  {
    id: 'settings',
    label: 'Settings',
    icon: 'Settings',
    module: 'Settings',
    children: [
      { id: 'company-profile', label: 'Company profile', icon: 'Building2', module: 'Settings' },
      { id: 'supabase', label: 'Supabase', icon: 'Database', module: 'Settings' },
      { id: 'user-management', label: 'User management', icon: 'UserRoundCog', module: 'Settings' },
      { id: 'audit-trails', label: 'Audit trails', icon: 'History', module: 'Settings' },
    ],
  },
];

export const ROUTE_LABELS: Record<RouteId, string> = {
  dashboard: 'Dashboard',
  inwards: 'Inwards',
  outwards: 'Outwards',
  payments: 'Payments & adjustments',
  stock: 'Stock',
  customers: 'Customers',
  staff: 'Staff master',
  items: 'Items',
  packets: 'Packets',
  'customer-ledger': 'Customer ledger',
  'silver-register': 'Silver register',
  'cash-register': 'Cash register',
  'daily-reports': 'Daily reports',
  'financial-reports': 'Financial reports',
  'rate-cut-report': 'Rate cut report',
  'all-transactions': 'All transactions',
  shortcuts: 'Shortcuts',
  'company-profile': 'Company profile',
  supabase: 'Supabase',
  whatsapp: 'WhatsApp integration',
  'user-management': 'User management',
  'audit-trails': 'Audit trails',
};

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { computePartyBalance, computeRateCutReport, getBucketStatus } from '../shared/accounting.ts';
import { SHORTCUT_ACTIONS, type ShortcutActionDef } from '../shared/constants.ts';
import { getTodayIST, toBigInt } from '../shared/exact.ts';
import type {
  Customer,
  ItemMaster,
  LocationScope,
  ModuleKey,
  PacketPreset,
  RouteId,
  SessionInfo,
  StaffMember,
  SyncStatus,
  TransactionRecord,
  WorkspaceState,
} from '../shared/types.ts';
import { AuthScreen, LoadingSplash } from './components/AuthScreen.tsx';
import { CustomizeDashboardModal } from './components/CustomizeDashboardModal.tsx';
import { DocumentPreviewModal } from './components/DocumentPreviewModal.tsx';
import { CustomerDialog, ItemDialog, PacketDialog, StaffDialog } from './components/MasterDialogs.tsx';
import { SearchDialog } from './components/SearchDialog.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import { TopBar } from './components/TopBar.tsx';
import { api } from './lib/api.ts';
import { CustomerLedgerPage } from './pages/CustomerLedgerPage.tsx';
import { DashboardPage } from './pages/DashboardPage.tsx';
import { CustomersPage, ItemsPage, PacketsPage, StaffMasterPage } from './pages/MastersPages.tsx';
import { PaymentsPage } from './pages/PaymentsPage.tsx';
import { CashRegisterPage, SilverRegisterPage } from './pages/RegistersPages.tsx';
import {
  AllTransactionsPage,
  DailyReportsPage,
  FinancialReportsPage,
  RateCutReportPage,
} from './pages/ReportsPages.tsx';
import {
  AuditTrailsPage,
  CompanyProfilePage,
  SupabasePage,
  UserManagementPage,
} from './pages/SettingsPages.tsx';
import { ShortcutsPage } from './pages/ShortcutsPage.tsx';
import { StockPage } from './pages/StockPage.tsx';
import { TradeEntryPage } from './pages/TradeEntryPage.tsx';
import { WhatsAppSettingsPage } from './pages/WhatsAppSettingsPage.tsx';

const VALID_ROUTES: RouteId[] = [
  'dashboard', 'inwards', 'outwards', 'payments', 'stock',
  'customers', 'staff', 'items', 'packets',
  'customer-ledger', 'silver-register', 'cash-register',
  'daily-reports', 'financial-reports', 'rate-cut-report', 'all-transactions',
  'shortcuts', 'company-profile', 'supabase', 'whatsapp', 'user-management', 'audit-trails',
];

const ROUTE_MODULE_MAP: Record<RouteId, ModuleKey> = {
  dashboard: 'Dashboard',
  shortcuts: 'Dashboard',
  inwards: 'Inwards',
  outwards: 'Outwards',
  payments: 'Payments',
  stock: 'Stock',
  customers: 'Masters',
  staff: 'Masters',
  items: 'Masters',
  packets: 'Masters',
  'customer-ledger': 'Customer ledger',
  'silver-register': 'Registers',
  'cash-register': 'Registers',
  'daily-reports': 'Reports',
  'financial-reports': 'Reports',
  'rate-cut-report': 'Reports',
  'all-transactions': 'Reports',
  'company-profile': 'Settings',
  supabase: 'Settings',
  whatsapp: 'Settings',
  'user-management': 'Settings',
  'audit-trails': 'Settings',
};

function routeFromPathname(): RouteId {
  const seg = window.location.pathname.replace(/^\/+|\/+$/g, '') as RouteId;
  return VALID_ROUTES.includes(seg) ? seg : 'dashboard';
}

export default function App() {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [workspace, setWorkspace] = useState<WorkspaceState | null>(null);
  const [loadError, setLoadError] = useState('');
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('preview');

  const [route, setRoute] = useState<RouteId>(() => routeFromPathname());
  const [routeTab, setRouteTab] = useState<string>('');
  const [locationScope, setLocationScope] = useState<LocationScope>('All locations');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Selected cross-screen context
  const [ledgerPartyId, setLedgerPartyId] = useState<string | null>(null);
  const [stockItemId, setStockItemId] = useState<string | null>(null);
  const [preselectPartyId, setPreselectPartyId] = useState<string | null>(null);
  const [preselectItemId, setPreselectItemId] = useState<string | null>(null);

  // Modals
  const [searchOpen, setSearchOpen] = useState(false);
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [customerDialog, setCustomerDialog] = useState<{ open: boolean; editing: Customer | null; onCreated?: (c: Customer) => void }>({ open: false, editing: null });
  const [staffDialog, setStaffDialog] = useState<{ open: boolean; editing: StaffMember | null }>({ open: false, editing: null });
  const [itemDialog, setItemDialog] = useState<{ open: boolean; editing: ItemMaster | null; onCreated?: (it: ItemMaster) => void }>({ open: false, editing: null });
  const [packetDialog, setPacketDialog] = useState<{ open: boolean; editing: PacketPreset | null }>({ open: false, editing: null });
  const [previewTx, setPreviewTx] = useState<{ tx: TransactionRecord | null; saved: boolean }>({ tx: null, saved: false });

  const todayDate = getTodayIST();
  const isDirtyRef = useRef(false);

  const navigate = useCallback((next: RouteId, opts?: { tab?: string; partyId?: string | null; itemId?: string | null }) => {
    setRoute(next);
    if (opts?.tab !== undefined) setRouteTab(opts.tab);
    else setRouteTab('');
    if (next === 'customer-ledger') setLedgerPartyId(opts?.partyId ?? null);
    if (next === 'stock') setStockItemId(opts?.itemId ?? null);
    setPreselectPartyId(next === 'inwards' || next === 'outwards' ? (opts?.partyId ?? null) : null);
    setPreselectItemId(next === 'outwards' ? (opts?.itemId ?? null) : null);
    const path = next === 'dashboard' ? '/' : `/${next}`;
    if (window.location.pathname !== path) {
      window.history.pushState({}, '', path);
    }
  }, []);

  useEffect(() => {
    const onPop = () => setRoute(routeFromPathname());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const refreshWorkspace = useCallback(async () => {
    try {
      const ws = await api.getWorkspace();
      setWorkspace(ws);
      setLoadError('');
      setSyncStatus(ws.dbSyncReady ? 'synced' : ws.projectHost ? 'sync_paused' : 'preview');
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load workspace.');
      setSyncStatus('retrying');
    }
  }, []);

  const checkSession = useCallback(async () => {
    try {
      const s = await api.getSession();
      setSession(s);
      if (s.authenticated) {
        await refreshWorkspace();
      } else {
        setWorkspace(null);
      }
    } catch {
      setSession({
        configured: true,
        localPreviewAvailable: false,
        trialLoginAvailable: true,
        usingDefaultPassword: false,
        supabaseConnected: false,
        supabaseHost: null,
        supabaseSource: 'none',
        authenticated: false,
        mode: 'none',
        user: null,
        ownerOnlyMode: true,
        message: 'Could not reach the Silverdesk server. Check your connection and try again.',
      });
    }
  }, [refreshWorkspace]);

  useEffect(() => {
    void checkSession();
  }, [checkSession]);

  // Background incremental revision poll (every 30s when visible)
  useEffect(() => {
    if (!workspace) return;
    const poll = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const s = await api.getSyncStatus();
        if (s.revision !== workspace.revision && !isDirtyRef.current) {
          await refreshWorkspace();
        }
      } catch {
        setSyncStatus('retrying');
      }
    };
    const timer = window.setInterval(() => void poll(), 30_000);
    window.addEventListener('focus', poll);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', poll);
    };
  }, [workspace, refreshWorkspace]);

  const canAccessModule = useCallback(
    (mod: ModuleKey) => {
      if (!workspace) return false;
      return workspace.currentUser.isOwner || workspace.currentUser.modules.includes(mod);
    },
    [workspace]
  );

  const triggerShortcutAction = useCallback(
    (action: ShortcutActionDef) => {
      if (!canAccessModule(action.requiredModule)) return;
      if (action.openDialog === 'add-customer') {
        setCustomerDialog({ open: true, editing: null });
        return;
      }
      if (action.openDialog === 'add-item') {
        setItemDialog({ open: true, editing: null });
        return;
      }
      navigate(action.route, { tab: action.tab });
    },
    [navigate, canAccessModule]
  );

  // Global keyboard shortcuts (Ctrl+K for search, custom combos when not typing/in modal)
  useEffect(() => {
    if (!workspace) return;
    const onKey = (e: KeyboardEvent) => {
      const isCtrlK = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k';
      if (isCtrlK) {
        e.preventDefault();
        setSearchOpen((v) => !v);
        return;
      }

      const target = e.target as HTMLElement | null;
      const inInput = target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
      const anyModal = Boolean(
        searchOpen ||
          customizeOpen ||
          customerDialog.open ||
          staffDialog.open ||
          itemDialog.open ||
          packetDialog.open ||
          previewTx.tx
      );
      if (inInput || anyModal) return;

      const hasMod = e.ctrlKey || e.metaKey || e.altKey || e.shiftKey;
      if (!hasMod) return;
      let key = e.key;
      if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
      else if (/^Digit[0-9]$/.test(e.code)) key = e.code.slice(5);
      else key = key.toUpperCase();
      if (!/^[A-Z0-9]$/.test(key)) return;
      const parts: string[] = [];
      if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
      if (e.altKey) parts.push('Alt');
      if (e.shiftKey) parts.push('Shift');
      parts.push(key);
      const pressed = parts.join('+').toUpperCase();

      const matchedEntry = Object.entries(workspace.preferences.shortcutKeys).find(
        ([, combo]) => combo.toUpperCase().replace(/\s+/g, '') === pressed
      );
      if (matchedEntry) {
        const action = SHORTCUT_ACTIONS.find((a) => a.id === matchedEntry[0]);
        if (action) {
          e.preventDefault();
          triggerShortcutAction(action);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [workspace, searchOpen, customizeOpen, customerDialog.open, staffDialog.open, itemDialog.open, packetDialog.open, previewTx.tx, triggerShortcutAction]);

  // Notification metrics (scoped to selected location & today)
  const notifications = useMemo(() => {
    if (!workspace) return { pendingRateCutMg: 0n, openDuesCount: 0 };
    const rc = computeRateCutReport(workspace.transactions, {
      fromDate: '0001-01-01',
      toDate: todayDate,
      locationScope,
    });
    let openDuesCount = 0;
    for (const c of workspace.customers) {
      const b = computePartyBalance(workspace.transactions, c.id, { asOfDate: todayDate, locationScope });
      const hasDue =
        getBucketStatus(toBigInt(b.fineMg), toBigInt(b.advanceReceivedFineMg), toBigInt(b.advancePaidFineMg)) === 'to_collect' ||
        getBucketStatus(toBigInt(b.silverAmountPaise), toBigInt(b.advanceReceivedSilverPaise), toBigInt(b.advancePaidSilverPaise)) === 'to_collect' ||
        getBucketStatus(toBigInt(b.makingPaise), toBigInt(b.advanceReceivedMakingPaise), toBigInt(b.advancePaidMakingPaise)) === 'to_collect' ||
        getBucketStatus(toBigInt(b.piecePaise), toBigInt(b.advanceReceivedPiecePaise), toBigInt(b.advancePaidPiecePaise)) === 'to_collect';
      if (hasDue) openDuesCount += 1;
    }
    return { pendingRateCutMg: rc.closingPendingMg, openDuesCount };
  }, [workspace, locationScope, todayDate]);

  if (!session) return <LoadingSplash />;
  if (!session.authenticated || !workspace) {
    return (
      <AuthScreen
        session={session}
        onAuthenticated={checkSession}
        onRetry={checkSession}
      />
    );
  }

  const handleToggleNav = () => {
    if (window.innerWidth <= 920) {
      setMobileMenuOpen((v) => !v);
    } else {
      setSidebarCollapsed((v) => !v);
    }
  };

  const handleSignOut = async () => {
    await api.logout();
    setWorkspace(null);
    await checkSession();
  };

  const handleTxSaved = async (tx: TransactionRecord) => {
    await refreshWorkspace();
    setPreviewTx({ tx, saved: true });
  };

  const handleReverseTx = async (txId: string, reason: string) => {
    await api.reverseTransaction(txId, reason);
    await refreshWorkspace();
  };

  const previewAfterBal =
    previewTx.tx?.partyId
      ? computePartyBalance(workspace.transactions, previewTx.tx.partyId, {
          asOfDate: previewTx.tx.businessDate,
          locationScope: previewTx.tx.location,
        })
      : undefined;

  return (
    <div className="min-h-screen bg-[#f6f8fc]">
      <Sidebar
        activeRoute={route}
        onNavigate={(r) => navigate(r)}
        collapsed={sidebarCollapsed}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        user={workspace.currentUser}
      />

      <div
        className="transition-[margin-left] duration-150 min-w-0 flex flex-col min-h-screen max-[920px]:!ml-0"
        style={{ marginLeft: sidebarCollapsed ? '76px' : 'var(--sd-sidebar-w)' }}
      >
        <TopBar
          onToggleNav={handleToggleNav}
          locationScope={locationScope}
          onLocationChange={setLocationScope}
          onOpenSearch={() => setSearchOpen(true)}
          user={workspace.currentUser}
          companyName={workspace.profile.companyName}
          syncStatus={syncStatus}
          todayDate={todayDate}
          pendingRateCutMg={notifications.pendingRateCutMg}
          openDuesPartiesCount={notifications.openDuesCount}
          onNavigate={(r) => navigate(r)}
          onSignOut={() => void handleSignOut()}
        />

        <main
          className="flex-1 w-full mx-auto min-w-0 pb-10"
          style={{
            maxWidth: '1760px',
            paddingLeft: 'var(--sd-pad-x)',
            paddingRight: 'var(--sd-pad-x)',
            paddingTop: 'var(--sd-pad-top)',
          }}
        >
          {loadError && (
            <div className="mb-4 rounded-xl bg-[#fff0f2] border border-[#f5c2c9] px-4 py-2.5 text-[13px] text-[#be243b]">
              {loadError}
            </div>
          )}

          {!canAccessModule(ROUTE_MODULE_MAP[route]) ? (
            <div className="sd-card p-8 max-w-[520px] mx-auto mt-8 text-center space-y-3">
              <h1 className="text-[20px] font-semibold text-[#141e35]">Access restricted</h1>
              <p className="text-[14px] text-[#68758b]">
                Your account does not have access to {ROUTE_MODULE_MAP[route]}. Contact the workspace owner if you need permission.
              </p>
              <button type="button" onClick={() => navigate('dashboard')} className="sd-btn sd-btn-primary">
                Back to Dashboard
              </button>
            </div>
          ) : (
            <>
          {route === 'dashboard' && (
            <DashboardPage
              preferences={workspace.preferences}
              onTriggerAction={triggerShortcutAction}
              onOpenCustomize={() => setCustomizeOpen(true)}
            />
          )}

          {route === 'shortcuts' && (
            <ShortcutsPage
              preferences={workspace.preferences}
              company={workspace.profile}
              onSavePreferences={async (next) => {
                const res = await api.savePreferences(next);
                setWorkspace((prev) => (prev ? { ...prev, preferences: res.preferences, revision: res.revision } : prev));
              }}
              onNavigate={(r) => navigate(r)}
            />
          )}

          {route === 'customers' && (
            <CustomersPage
              customers={workspace.customers}
              company={workspace.profile}
              onAdd={() => setCustomerDialog({ open: true, editing: null })}
              onEdit={(c) => setCustomerDialog({ open: true, editing: c })}
              onOpenLedger={(id) => navigate('customer-ledger', { partyId: id })}
            />
          )}

          {route === 'staff' && (
            <StaffMasterPage
              staff={workspace.staff}
              company={workspace.profile}
              locationScope={locationScope}
              onAdd={() => setStaffDialog({ open: true, editing: null })}
              onEdit={(s) => setStaffDialog({ open: true, editing: s })}
            />
          )}

          {route === 'items' && (
            <ItemsPage
              items={workspace.items}
              company={workspace.profile}
              onAdd={() => setItemDialog({ open: true, editing: null })}
              onEdit={(it) => setItemDialog({ open: true, editing: it })}
            />
          )}

          {route === 'packets' && (
            <PacketsPage
              packets={workspace.packets}
              company={workspace.profile}
              onAdd={() => setPacketDialog({ open: true, editing: null })}
              onEdit={(p) => setPacketDialog({ open: true, editing: p })}
            />
          )}

          {route === 'inwards' && (
            <TradeEntryPage
              direction="inward"
              activeTab={routeTab}
              onTabChange={setRouteTab}
              locationScope={locationScope}
              customers={workspace.customers}
              items={workspace.items}
              packets={workspace.packets}
              transactions={workspace.transactions}
              preselectPartyId={preselectPartyId}
              onGoAllTransactions={() => navigate('all-transactions')}
              onOpenAddCustomer={(onCreated) => setCustomerDialog({ open: true, editing: null, onCreated })}
              onOpenAddItem={(onCreated) => setItemDialog({ open: true, editing: null, onCreated })}
              onSaved={(tx) => void handleTxSaved(tx)}
              onDirtyChange={(d) => { isDirtyRef.current = d; }}
            />
          )}

          {route === 'outwards' && (
            <TradeEntryPage
              direction="outward"
              activeTab={routeTab}
              onTabChange={setRouteTab}
              locationScope={locationScope}
              customers={workspace.customers}
              items={workspace.items}
              packets={workspace.packets}
              transactions={workspace.transactions}
              preselectPartyId={preselectPartyId}
              preselectItemId={preselectItemId}
              onGoAllTransactions={() => navigate('all-transactions')}
              onOpenAddCustomer={(onCreated) => setCustomerDialog({ open: true, editing: null, onCreated })}
              onOpenAddItem={(onCreated) => setItemDialog({ open: true, editing: null, onCreated })}
              onSaved={(tx) => void handleTxSaved(tx)}
              onDirtyChange={(d) => { isDirtyRef.current = d; }}
            />
          )}

          {route === 'payments' && (
            <PaymentsPage
              activeTab={routeTab}
              onTabChange={setRouteTab}
              locationScope={locationScope}
              customers={workspace.customers}
              transactions={workspace.transactions}
              onGoAllTransactions={() => navigate('all-transactions')}
              onSaved={(tx) => void handleTxSaved(tx)}
            />
          )}

          {route === 'stock' && (
            <StockPage
              transactions={workspace.transactions}
              items={workspace.items}
              company={workspace.profile}
              locationScope={locationScope}
              initialItemId={stockItemId}
              onNewInward={() => navigate('inwards', { tab: 'Jewellery / Bullion' })}
              onNewSaleWithItem={(itemId) => navigate('outwards', { tab: 'Jewellery / Bullion', itemId })}
              onEditItem={(it) => setItemDialog({ open: true, editing: it })}
            />
          )}

          {route === 'customer-ledger' && (
            <CustomerLedgerPage
              customers={workspace.customers}
              transactions={workspace.transactions}
              company={workspace.profile}
              locationScope={locationScope}
              selectedPartyId={ledgerPartyId}
              onSelectParty={setLedgerPartyId}
              onReceivePayment={(partyId) => navigate('inwards', { tab: 'Payment', partyId })}
              onViewTransaction={(tx) => setPreviewTx({ tx, saved: false })}
            />
          )}

          {route === 'silver-register' && (
            <SilverRegisterPage
              transactions={workspace.transactions}
              company={workspace.profile}
              locationScope={locationScope}
              onViewTransaction={(tx) => setPreviewTx({ tx, saved: false })}
            />
          )}

          {route === 'cash-register' && (
            <CashRegisterPage
              transactions={workspace.transactions}
              company={workspace.profile}
              locationScope={locationScope}
              onViewTransaction={(tx) => setPreviewTx({ tx, saved: false })}
            />
          )}

          {route === 'daily-reports' && (
            <DailyReportsPage
              transactions={workspace.transactions}
              items={workspace.items}
              company={workspace.profile}
              locationScope={locationScope}
              whatsappStatuses={workspace.whatsappStatuses}
              onViewTransaction={(tx) => setPreviewTx({ tx, saved: false })}
              onOpenParty={(id) => navigate('customer-ledger', { partyId: id })}
            />
          )}

          {route === 'financial-reports' && (
            <FinancialReportsPage
              transactions={workspace.transactions}
              items={workspace.items}
              company={workspace.profile}
              locationScope={locationScope}
              whatsappStatuses={workspace.whatsappStatuses}
              onViewTransaction={(tx) => setPreviewTx({ tx, saved: false })}
              onOpenParty={(id) => navigate('customer-ledger', { partyId: id })}
            />
          )}

          {route === 'rate-cut-report' && (
            <RateCutReportPage
              transactions={workspace.transactions}
              company={workspace.profile}
              locationScope={locationScope}
              onViewTransaction={(tx) => setPreviewTx({ tx, saved: false })}
            />
          )}

          {route === 'all-transactions' && (
            <AllTransactionsPage
              transactions={workspace.transactions}
              company={workspace.profile}
              locationScope={locationScope}
              whatsappStatuses={workspace.whatsappStatuses}
              onViewTransaction={(tx) => setPreviewTx({ tx, saved: false })}
              onOpenParty={(id) => navigate('customer-ledger', { partyId: id })}
            />
          )}

          {route === 'company-profile' && (
            <CompanyProfilePage
              profile={workspace.profile}
              onProfileUpdated={(p) => setWorkspace((prev) => (prev ? { ...prev, profile: p } : prev))}
              onGoSupabase={() => navigate('supabase')}
              onGoWhatsApp={() => navigate('whatsapp')}
            />
          )}

          {route === 'supabase' && (
            <SupabasePage
              mode={workspace.mode}
              projectHost={workspace.projectHost}
              revision={workspace.revision}
              lastSyncAt={workspace.lastSyncAt}
              syncStatus={syncStatus}
              security={workspace.security}
              devices={workspace.devices}
              isOwner={workspace.currentUser.isOwner}
              onSyncNow={refreshWorkspace}
              onSignOut={() => void handleSignOut()}
              onSecurityUpdated={(s) => setWorkspace((prev) => (prev ? { ...prev, security: s } : prev))}
              onDevicesChanged={(d) => setWorkspace((prev) => (prev ? { ...prev, devices: d } : prev))}
              onGoWhatsApp={() => navigate('whatsapp')}
            />
          )}

          {route === 'whatsapp' && (
            <WhatsAppSettingsPage
              isOwner={workspace.currentUser.isOwner}
              onNavigateSettings={(r) => navigate(r)}
            />
          )}

          {route === 'user-management' && (
            <UserManagementPage
              users={workspace.users}
              company={workspace.profile}
              isOwner={workspace.currentUser.isOwner}
              onUsersChanged={(u) => setWorkspace((prev) => (prev ? { ...prev, users: u } : prev))}
            />
          )}

          {route === 'audit-trails' && (
            <AuditTrailsPage events={workspace.auditEvents} company={workspace.profile} />
          )}
            </>
          )}
        </main>
      </div>

      {/* Global Modals */}
      <SearchDialog
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        user={workspace.currentUser}
        customers={workspace.customers}
        items={workspace.items}
        transactions={workspace.transactions}
        onNavigate={(r) => navigate(r)}
        onOpenParty={(id) => navigate('customer-ledger', { partyId: id })}
        onOpenStockItem={(id) => navigate('stock', { itemId: id })}
        onOpenTransaction={(tx) => setPreviewTx({ tx, saved: false })}
      />

      <CustomizeDashboardModal
        open={customizeOpen}
        onClose={() => setCustomizeOpen(false)}
        pinnedIds={workspace.preferences.pinnedShortcutIds}
        onSave={async (nextIds) => {
          const res = await api.savePreferences({ pinnedShortcutIds: nextIds });
          setWorkspace((prev) => (prev ? { ...prev, preferences: res.preferences, revision: res.revision } : prev));
        }}
      />

      <CustomerDialog
        open={customerDialog.open}
        initial={customerDialog.editing}
        onClose={() => setCustomerDialog({ open: false, editing: null })}
        onSave={async (payload) => {
          const res = await api.saveCustomer(payload);
          await refreshWorkspace();
          customerDialog.onCreated?.(res.customer);
          return res.customer;
        }}
      />

      <StaffDialog
        open={staffDialog.open}
        initial={staffDialog.editing}
        defaultLocation={locationScope === 'Warehouse' ? 'Warehouse' : 'Showroom'}
        onClose={() => setStaffDialog({ open: false, editing: null })}
        onSave={async (payload) => {
          const res = await api.saveStaff(payload);
          await refreshWorkspace();
          return res.staff;
        }}
      />

      <ItemDialog
        open={itemDialog.open}
        initial={itemDialog.editing}
        onClose={() => setItemDialog({ open: false, editing: null })}
        onSave={async (payload) => {
          const res = await api.saveItem(payload);
          await refreshWorkspace();
          itemDialog.onCreated?.(res.item);
          return res.item;
        }}
      />

      <PacketDialog
        open={packetDialog.open}
        initial={packetDialog.editing}
        onClose={() => setPacketDialog({ open: false, editing: null })}
        onSave={async (payload) => {
          const res = await api.savePacket(payload);
          await refreshWorkspace();
          return res.packet;
        }}
      />

      <DocumentPreviewModal
        open={Boolean(previewTx.tx)}
        onClose={() => setPreviewTx({ tx: null, saved: false })}
        tx={previewTx.tx}
        savedMode={previewTx.saved}
        workspaceMode={workspace.mode}
        afterBalance={previewAfterBal}
        whatsappStatus={previewTx.tx ? workspace.whatsappStatuses?.[previewTx.tx.id] ?? null : null}
        canReverse={workspace.currentUser.isOwner}
        onOpenPartyLedger={(partyId) => navigate('customer-ledger', { partyId })}
        onReverse={handleReverseTx}
      />
    </div>
  );
}

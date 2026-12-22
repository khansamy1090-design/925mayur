import { useEffect, useRef, useState } from 'react';
import {
  Bell,
  Building2,
  ChevronDown,
  Database,
  History,
  KeyRound,
  LogOut,
  MapPin,
  PanelLeft,
  Search,
  Store,
  UserRoundCog,
  Warehouse,
} from 'lucide-react';
import { LOCATION_SCOPES } from '../../shared/constants.ts';
import type { LocationScope, RouteId, SyncStatus, UserAccount } from '../../shared/types.ts';
import { formatBusinessDate, formatGrams } from '../../shared/exact.ts';

function syncMeta(status: SyncStatus): { label: string; dot: string } {
  switch (status) {
    case 'connected':
      return { label: 'Connected', dot: '#08af80' };
    case 'synced':
      return { label: 'Synced', dot: '#08af80' };
    case 'saving':
      return { label: 'Saving…', dot: '#245ef5' };
    case 'new_changes':
      return { label: 'New changes', dot: '#245ef5' };
    case 'retrying':
      return { label: 'Retrying', dot: '#f48924' };
    case 'sync_paused':
      return { label: 'Sync paused', dot: '#f48924' };
    case 'preview':
      return { label: 'Local preview', dot: '#f48924' };
  }
}

export function TopBar({
  onToggleNav,
  locationScope,
  onLocationChange,
  onOpenSearch,
  user,
  companyName,
  syncStatus,
  todayDate,
  pendingRateCutMg,
  openDuesPartiesCount,
  onNavigate,
  onSignOut,
}: {
  onToggleNav: () => void;
  locationScope: LocationScope;
  onLocationChange: (loc: LocationScope) => void;
  onOpenSearch: () => void;
  user: UserAccount;
  companyName: string;
  syncStatus: SyncStatus;
  todayDate: string;
  pendingRateCutMg: bigint;
  openDuesPartiesCount: number;
  onNavigate: (route: RouteId) => void;
  onSignOut: () => void;
}) {
  const [locOpen, setLocOpen] = useState(false);
  const [bellOpen, setBellOpen] = useState(false);
  const [acctOpen, setAcctOpen] = useState(false);
  const [bellRead, setBellRead] = useState(false);
  const barRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) {
        setLocOpen(false);
        setBellOpen(false);
        setAcctOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLocOpen(false);
        setBellOpen(false);
        setAcctOpen(false);
      }
    };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  const hasUnread = !bellRead && (pendingRateCutMg !== 0n || openDuesPartiesCount > 0);
  const sMeta = syncMeta(syncStatus);
  const initials = (user.fullName || 'O')
    .split(/\s+/)
    .map((p) => p[0])
    .join('')
    .toUpperCase()
    .slice(0, 2);

  const LocIcon = locationScope === 'Warehouse' ? Warehouse : locationScope === 'Showroom' ? Store : MapPin;

  return (
    <header
      ref={barRef}
      className="sticky top-0 z-20 bg-white border-b border-[#e3e8f0] flex items-center justify-between gap-2 px-[var(--sd-pad-x)]"
      style={{ height: 'var(--sd-topbar-h)' }}
    >
      {/* Left: Toggle navigation + Location selector */}
      <div className="flex items-center gap-2 sm:gap-3 min-w-0">
        <button
          type="button"
          onClick={onToggleNav}
          aria-label="Toggle navigation"
          title="Toggle navigation"
          className="w-9 h-9 rounded-lg flex items-center justify-center text-[#455269] hover:bg-[#f4f7fc] hover:text-[#141e35] shrink-0 cursor-pointer"
        >
          <PanelLeft size={19} strokeWidth={1.75} />
        </button>

        <div className="h-5 w-px bg-[#e3e8f0] hidden sm:block shrink-0" />

        <div className="relative">
          <button
            type="button"
            onClick={() => {
              setLocOpen((v) => !v);
              setBellOpen(false);
              setAcctOpen(false);
            }}
            className="h-9 px-2.5 rounded-lg flex items-center gap-2 text-[14px] font-medium text-[#141e35] hover:bg-[#f4f7fc] cursor-pointer whitespace-nowrap"
          >
            <LocIcon size={17} strokeWidth={1.8} className="text-[#245ef5] shrink-0" />
            <span className="max-[420px]:hidden">{locationScope}</span>
            <ChevronDown size={14} className="text-[#68758b]" />
          </button>

          {locOpen && (
            <div
              className="absolute left-0 mt-1.5 w-[190px] bg-white border border-[#e3e8f0] rounded-[12px] p-1.5 z-50"
              style={{ boxShadow: '0 12px 30px rgba(20, 30, 53, 0.12)' }}
            >
              {LOCATION_SCOPES.map((loc) => {
                const Icon = loc === 'Warehouse' ? Warehouse : loc === 'Showroom' ? Store : MapPin;
                const active = locationScope === loc;
                return (
                  <button
                    key={loc}
                    type="button"
                    onClick={() => {
                      onLocationChange(loc);
                      setLocOpen(false);
                    }}
                    className={`w-full h-9 px-2.5 rounded-lg flex items-center gap-2.5 text-[13.5px] font-medium cursor-pointer ${
                      active ? 'bg-[#eaf1ff] text-[#215df3]' : 'text-[#455269] hover:bg-[#f4f7fc]'
                    }`}
                  >
                    <Icon size={16} />
                    <span>{loc}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Right: Search, Bell, Avatar + Account popover */}
      <div className="flex items-center gap-1.5 sm:gap-3 shrink-0">
        {/* Search trigger */}
        <button
          type="button"
          onClick={onOpenSearch}
          className="h-9 rounded-lg border border-[#e3e8f0] bg-[#f8fafd] hover:bg-[#f2f5fb] px-2.5 sm:px-3 flex items-center gap-2 text-[13.5px] text-[#68758b] cursor-pointer md:w-[270px] lg:w-[310px]"
          aria-label="Search customers, items, bills"
        >
          <Search size={16} className="shrink-0 text-[#68758b]" />
          <span className="hidden md:inline truncate flex-1 text-left">Search customers, items, bills…</span>
          <kbd className="hidden lg:inline-flex items-center px-1.5 py-0.5 text-[11px] font-medium text-[#68758b] bg-white border border-[#e3e8f0] rounded">
            Ctrl K
          </kbd>
        </button>

        {/* Bell: Account updates */}
        <div className="relative">
          <button
            type="button"
            onClick={() => {
              setBellOpen((v) => !v);
              setLocOpen(false);
              setAcctOpen(false);
              setBellRead(true);
            }}
            aria-label="Account updates"
            className="w-9 h-9 rounded-lg flex items-center justify-center text-[#455269] hover:bg-[#f4f7fc] relative cursor-pointer"
          >
            <Bell size={19} strokeWidth={1.75} />
            {hasUnread && (
              <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-[#245ef5]" />
            )}
          </button>

          {bellOpen && (
            <div
              className="absolute right-0 mt-1.5 w-[290px] max-w-[90vw] bg-white border border-[#e3e8f0] rounded-[12px] p-3 z-50"
              style={{ boxShadow: '0 12px 30px rgba(20, 30, 53, 0.14)' }}
            >
              <div className="flex items-center justify-between pb-2 border-b border-[#edf1f7]">
                <span className="text-[14px] font-semibold text-[#141e35]">Account updates</span>
                <span className="text-[12px] text-[#68758b]">{formatBusinessDate(todayDate)}</span>
              </div>
              <div className="text-[12px] text-[#68758b] mt-2 mb-1">{locationScope}</div>
              <div className="space-y-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setBellOpen(false);
                    onNavigate('rate-cut-report');
                  }}
                  className="w-full p-2.5 rounded-lg bg-[#f8fafd] hover:bg-[#eef3fc] text-left cursor-pointer transition-colors"
                >
                  <div className="text-[12px] text-[#68758b]">
                    {pendingRateCutMg < 0n ? 'Excess rate cut' : 'Pending rate cut'}
                  </div>
                  <div className="text-[14px] font-semibold text-[#141e35] sd-tabular mt-0.5">
                    {formatGrams(pendingRateCutMg < 0n ? -pendingRateCutMg : pendingRateCutMg)}
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setBellOpen(false);
                    onNavigate('customer-ledger');
                  }}
                  className="w-full p-2.5 rounded-lg bg-[#f8fafd] hover:bg-[#eef3fc] text-left cursor-pointer transition-colors"
                >
                  <div className="text-[12px] text-[#68758b]">Parties with open dues</div>
                  <div className="text-[14px] font-semibold text-[#141e35] sd-tabular mt-0.5">
                    {openDuesPartiesCount} {openDuesPartiesCount === 1 ? 'party' : 'parties'}
                  </div>
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="h-5 w-px bg-[#e3e8f0] hidden sm:block" />

        {/* Account popover */}
        <div className="relative">
          <button
            type="button"
            onClick={() => {
              setAcctOpen((v) => !v);
              setLocOpen(false);
              setBellOpen(false);
            }}
            className="flex items-center gap-2.5 rounded-lg px-1.5 py-1 hover:bg-[#f4f7fc] cursor-pointer"
          >
            <div className="relative w-8 h-8 rounded-full bg-[#eaf1ff] text-[#215df3] text-[12px] font-semibold flex items-center justify-center shrink-0">
              {initials}
              <span
                className="w-2.5 h-2.5 rounded-full border-2 border-white absolute -bottom-0.5 -right-0.5"
                style={{ backgroundColor: sMeta.dot }}
              />
            </div>
            <div className="hidden sm:block text-left leading-tight">
              <div className="text-[13.5px] font-semibold text-[#141e35] truncate max-w-[110px]">
                {user.fullName}
              </div>
              <div className="text-[11.5px] text-[#68758b]">
                {user.role} · {sMeta.label}
              </div>
            </div>
            <ChevronDown size={14} className="text-[#68758b] hidden sm:block" />
          </button>

          {acctOpen && (
            <div
              className="absolute right-0 mt-1.5 w-[240px] max-w-[90vw] bg-white border border-[#e3e8f0] rounded-[12px] p-1.5 z-50"
              style={{ boxShadow: '0 12px 30px rgba(20, 30, 53, 0.14)' }}
            >
              <div className="px-3 py-2 border-b border-[#edf1f7] mb-1">
                <div className="text-[14px] font-semibold text-[#141e35] truncate">
                  {companyName || 'My showroom'}
                </div>
                <div className="flex items-center gap-1.5 text-[12px] text-[#68758b] mt-0.5">
                  <span className="w-2 h-2 rounded-full" style={{ backgroundColor: sMeta.dot }} />
                  <span>{sMeta.label}</span>
                </div>
              </div>

              {(user.isOwner || user.modules.includes('Settings')) &&
                [
                  { label: 'Company profile', route: 'company-profile' as RouteId, Icon: Building2 },
                  { label: 'Change password', route: 'supabase' as RouteId, Icon: KeyRound },
                  { label: 'User management', route: 'user-management' as RouteId, Icon: UserRoundCog },
                  { label: 'Audit trails', route: 'audit-trails' as RouteId, Icon: History },
                  { label: 'Supabase & Account', route: 'supabase' as RouteId, Icon: Database },
                ].map((it) => (
                  <button
                    key={it.label}
                    type="button"
                    onClick={() => {
                      setAcctOpen(false);
                      onNavigate(it.route);
                    }}
                    className="w-full h-9 px-3 rounded-lg flex items-center gap-2.5 text-[13.5px] text-[#455269] hover:bg-[#f4f7fc] hover:text-[#141e35] cursor-pointer"
                  >
                    <it.Icon size={16} />
                    <span>{it.label}</span>
                  </button>
                ))}

              <div className="my-1 border-t border-[#edf1f7]" />
              <button
                type="button"
                onClick={() => {
                  setAcctOpen(false);
                  onSignOut();
                }}
                className="w-full h-9 px-3 rounded-lg flex items-center gap-2.5 text-[13.5px] text-[#be243b] hover:bg-[#fff0f2] cursor-pointer"
              >
                <LogOut size={16} />
                <span>Sign out</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}

import { useEffect, useRef, useState } from 'react';
import { ChevronRight, X } from 'lucide-react';
import { BOTTOM_NAV_ITEMS, NAV_GROUPS, type NavItemDef } from '../../shared/constants.ts';
import type { ModuleKey, RouteId, UserAccount } from '../../shared/types.ts';
import { DiamondMark } from './DiamondMark.tsx';
import { AppIcon } from './Icons.tsx';

export function Sidebar({
  activeRoute,
  onNavigate,
  collapsed,
  mobileOpen,
  onCloseMobile,
  user,
}: {
  activeRoute: RouteId;
  onNavigate: (route: RouteId) => void;
  collapsed: boolean;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  user: UserAccount;
}) {
  const [flyoutId, setFlyoutId] = useState<string | null>(null);
  const [flyoutPos, setFlyoutPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const navRef = useRef<HTMLDivElement>(null);

  const canAccess = (mod?: ModuleKey) => !mod || user.isOwner || user.modules.includes(mod);

  useEffect(() => {
    if (!flyoutId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFlyoutId(null);
    };
    const onClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest('[data-sd-flyout]') && !target.closest('[data-sd-flyout-trigger]')) {
        setFlyoutId(null);
      }
    };
    const onScroll = () => setFlyoutId(null);
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onClick);
    const navEl = navRef.current;
    navEl?.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onClick);
      navEl?.removeEventListener('scroll', onScroll);
    };
  }, [flyoutId]);

  const openFlyout = (item: NavItemDef, el: HTMLElement) => {
    if (flyoutId === item.id) {
      setFlyoutId(null);
      return;
    }
    const rect = el.getBoundingClientRect();
    const estHeight = (item.children?.length || 4) * 42 + 24;
    const maxTop = Math.max(12, window.innerHeight - estHeight - 12);
    const top = Math.min(rect.top, maxTop);
    const left = Math.min(rect.right + 8, window.innerWidth - 235);
    setFlyoutPos({ top, left });
    setFlyoutId(item.id);
  };

  const renderItem = (item: NavItemDef) => {
    if (!canAccess(item.module)) return null;
    const isParentActive = item.children?.some((c) => c.id === activeRoute) || false;
    const isActive = item.route === activeRoute || isParentActive;

    return (
      <div key={item.id} className="relative">
        <button
          type="button"
          data-sd-flyout-trigger={item.children ? item.id : undefined}
          onClick={(e) => {
            if (item.children) {
              openFlyout(item, e.currentTarget);
            } else if (item.route) {
              setFlyoutId(null);
              onNavigate(item.route);
              onCloseMobile();
            }
          }}
          title={collapsed && !mobileOpen ? item.label : undefined}
          className={`w-full h-[42px] rounded-[8px] flex items-center text-[14px] font-medium transition-colors cursor-pointer ${
            collapsed && !mobileOpen ? 'justify-center px-0' : 'px-3 gap-[13px]'
          } ${
            isActive
              ? 'bg-[#eaf1ff] text-[#215df3]'
              : 'text-[#455269] hover:bg-[#f4f7fc] hover:text-[#141e35]'
          }`}
        >
          <AppIcon name={item.icon} size={19} strokeWidth={1.75} className="shrink-0" />
          {(!collapsed || mobileOpen) && (
            <>
              <span className="truncate flex-1 text-left">{item.label}</span>
              {item.children && (
                <ChevronRight
                  size={15}
                  className={`shrink-0 transition-transform ${
                    flyoutId === item.id ? 'rotate-90 text-[#215df3]' : 'text-[#8c98ad]'
                  }`}
                />
              )}
            </>
          )}
        </button>
      </div>
    );
  };

  const activeFlyoutItem = [...NAV_GROUPS.flatMap((g) => g.items), ...BOTTOM_NAV_ITEMS].find(
    (i) => i.id === flyoutId
  );

  const sidebarBody = (isMobileDrawer: boolean) => (
    <div className="h-full flex flex-col bg-white border-r border-[#e3e8f0] select-none">
      {/* Brand header */}
      <div
        className={`h-[72px] max-[780px]:h-[63px] shrink-0 flex items-center border-b border-transparent ${
          collapsed && !isMobileDrawer ? 'justify-center px-2' : 'justify-between px-4'
        }`}
      >
        <button
          type="button"
          onClick={() => {
            setFlyoutId(null);
            onNavigate('dashboard');
            onCloseMobile();
          }}
          className="flex items-center gap-2.5 cursor-pointer min-w-0"
        >
          <DiamondMark size={36} className="shrink-0" />
          {(!collapsed || isMobileDrawer) && (
            <span className="text-[19px] font-bold tracking-[-0.03em] text-[#141e35] truncate">
              Silverdesk
            </span>
          )}
        </button>
        {isMobileDrawer && (
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close navigation"
            className="w-8 h-8 rounded-lg flex items-center justify-center text-[#68758b] hover:bg-[#f2f5fa] cursor-pointer"
          >
            <X size={18} />
          </button>
        )}
      </div>

      {/* Main scrollable nav */}
      <nav ref={isMobileDrawer ? undefined : navRef} className="flex-1 overflow-y-auto px-3 py-2 space-y-5">
        {NAV_GROUPS.map((group, gIdx) => {
          const visibleItems = group.items.filter((i) => canAccess(i.module));
          if (!visibleItems.length) return null;
          return (
            <div key={gIdx} className="space-y-0.5">
              {group.heading && (!collapsed || isMobileDrawer) && (
                <div className="px-3 pb-1.5 text-[11px] font-semibold uppercase tracking-[0.07em] text-[#8390a5]">
                  {group.heading}
                </div>
              )}
              {visibleItems.map(renderItem)}
            </div>
          );
        })}
      </nav>

      {/* Pinned bottom group */}
      <div className="shrink-0 border-t border-[#edf1f7] px-3 py-3 space-y-0.5 bg-white">
        {BOTTOM_NAV_ITEMS.map(renderItem)}
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop fixed left sidebar (>=921px) */}
      <aside
        className="hidden min-[921px]:block fixed top-0 left-0 bottom-0 z-30 transition-[width] duration-150"
        style={{ width: collapsed ? '76px' : 'var(--sd-sidebar-w)' }}
      >
        {sidebarBody(false)}
      </aside>

      {/* Mobile / tablet overlay drawer (<=920px) */}
      {mobileOpen && (
        <div
          className="min-[921px]:hidden fixed inset-0 z-50 flex"
          style={{ backgroundColor: 'rgba(15, 25, 45, 0.36)' }}
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) onCloseMobile();
          }}
        >
          <aside className="w-[260px] max-w-[85vw] h-full shadow-xl">{sidebarBody(true)}</aside>
        </div>
      )}

      {/* Flyout submenu popover (Reports / Settings) */}
      {activeFlyoutItem?.children && (
        <div
          data-sd-flyout="true"
          className="fixed z-[70] w-[224px] bg-white border border-[#e3e8f0] rounded-[12px] p-1.5"
          style={{
            top: flyoutPos.top,
            left: flyoutPos.left,
            boxShadow: '0 12px 32px rgba(20, 30, 53, 0.14)',
          }}
        >
          <div className="px-2.5 py-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-[#8390a5]">
            {activeFlyoutItem.label}
          </div>
          {activeFlyoutItem.children.map((child) => {
            const active = activeRoute === child.id;
            return (
              <button
                key={child.id}
                type="button"
                onClick={() => {
                  setFlyoutId(null);
                  onNavigate(child.id);
                  onCloseMobile();
                }}
                className={`w-full h-[38px] rounded-[7px] px-2.5 flex items-center gap-2.5 text-[13.5px] font-medium cursor-pointer transition-colors ${
                  active ? 'bg-[#eaf1ff] text-[#215df3]' : 'text-[#455269] hover:bg-[#f4f7fc] hover:text-[#141e35]'
                }`}
              >
                <AppIcon name={child.icon} size={17} strokeWidth={1.75} className="shrink-0" />
                <span className="truncate">{child.label}</span>
              </button>
            );
          })}
        </div>
      )}
    </>
  );
}

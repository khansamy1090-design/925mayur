import { ArrowUpRight, Plus, SlidersHorizontal } from 'lucide-react';
import { SHORTCUT_ACTIONS, SHORTCUT_COLORS, type ShortcutActionDef } from '../../shared/constants.ts';
import type { UserPreferences } from '../../shared/types.ts';
import { AppIcon } from '../components/Icons.tsx';

function formatKeyChip(combo: string): string {
  return combo.replace(/\s*\+\s*/g, ' + ');
}

/**
 * Section 04: Dashboard is a shortcut launcher ONLY.
 * No metric tiles, totals, sales charts, welcome panel, balances, recent lists, transaction feed, or New entry button.
 */
export function DashboardPage({
  preferences,
  onTriggerAction,
  onOpenCustomize,
}: {
  preferences: UserPreferences;
  onTriggerAction: (action: ShortcutActionDef) => void;
  onOpenCustomize: () => void;
}) {
  const byId = new Map(SHORTCUT_ACTIONS.map((a) => [a.id, a]));
  const pinnedActions = preferences.pinnedShortcutIds
    .map((id) => byId.get(id))
    .filter((a): a is ShortcutActionDef => Boolean(a));

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4">
        <h1 className="sd-main-heading">Dashboard</h1>
        <button
          type="button"
          onClick={onOpenCustomize}
          className="sd-btn sd-btn-secondary"
        >
          <SlidersHorizontal size={16} strokeWidth={1.8} />
          <span>Customize</span>
        </button>
      </div>

      {pinnedActions.length === 0 ? (
        <button
          type="button"
          onClick={onOpenCustomize}
          className="w-full min-h-[200px] border-2 border-dashed border-[#cbd5e4] rounded-[18px] bg-white/60 hover:bg-white hover:border-[#245ef5] flex flex-col items-center justify-center gap-2.5 text-[#455269] cursor-pointer transition-colors"
        >
          <span className="w-12 h-12 rounded-[14px] bg-[#eaf1ff] text-[#245ef5] flex items-center justify-center">
            <Plus size={22} />
          </span>
          <span className="text-[16px] font-semibold text-[#141e35]">Choose shortcuts</span>
        </button>
      ) : (
        <div className="sd-launcher-grid">
          {pinnedActions.map((action) => {
            const col = SHORTCUT_COLORS[action.color];
            const combo = preferences.shortcutKeys[action.id];
            return (
              <button
                key={action.id}
                type="button"
                onClick={() => onTriggerAction(action)}
                className="sd-launcher-card group"
              >
                <div className="flex items-start justify-between gap-2 w-full">
                  <span
                    className="sd-launcher-icon"
                    style={{
                      background: `linear-gradient(145deg, ${col.from} 0%, ${col.to} 100%)`,
                      boxShadow: `0 6px 14px ${col.hex}2b`,
                    }}
                  >
                    <AppIcon name={action.icon} size={26} strokeWidth={1.85} />
                  </span>
                  {combo && (
                    <span className="sd-launcher-keychip inline-flex items-center px-2 py-1 rounded-[7px] bg-[#f4f7fc] border border-[#e3e8f0] text-[11.5px] font-medium text-[#68758b] whitespace-nowrap">
                      {formatKeyChip(combo)}
                    </span>
                  )}
                </div>

                <div className="flex items-end justify-between gap-2 w-full mt-4">
                  <span className="text-[16.5px] max-[590px]:text-[14.5px] font-semibold text-[#141e35] leading-snug">
                    {action.label}
                  </span>
                  <ArrowUpRight
                    size={18}
                    strokeWidth={1.9}
                    className="sd-launcher-arrow text-[#9aa6b8] group-hover:text-[#245ef5] shrink-0 transition-colors"
                  />
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

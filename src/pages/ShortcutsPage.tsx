import { useEffect, useState } from 'react';
import { Download, LayoutDashboard, X } from 'lucide-react';
import { SHORTCUT_ACTIONS, SHORTCUT_COLORS } from '../../shared/constants.ts';
import type { CompanyProfile, RouteId, UserPreferences } from '../../shared/types.ts';
import { AppIcon } from '../components/Icons.tsx';
import { Modal } from '../components/Modal.tsx';
import { downloadTablePDF } from '../lib/pdf.ts';

function normalizeComboFromEvent(e: KeyboardEvent): string | null {
  if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return null;
  const hasCtrl = e.ctrlKey || e.metaKey;
  const hasAlt = e.altKey;
  const hasShift = e.shiftKey;
  if (!hasCtrl && !hasAlt && !hasShift) return null;
  let key = e.key;
  if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
  else if (/^Digit[0-9]$/.test(e.code)) key = e.code.slice(5);
  else if (key.length === 1) key = key.toUpperCase();
  else return null;
  if (!/^[A-Z0-9]$/.test(key)) return null;
  const parts: string[] = [];
  if (hasCtrl) parts.push('Ctrl');
  if (hasAlt) parts.push('Alt');
  if (hasShift) parts.push('Shift');
  parts.push(key);
  return parts.join('+');
}

export function ShortcutsPage({
  preferences,
  company,
  onSavePreferences,
  onNavigate,
}: {
  preferences: UserPreferences;
  company: CompanyProfile;
  onSavePreferences: (next: { pinnedShortcutIds?: string[]; shortcutKeys?: Record<string, string> }) => Promise<void>;
  onNavigate: (route: RouteId) => void;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [captured, setCaptured] = useState('');
  const [keyError, setKeyError] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [pdfBusy, setPdfBusy] = useState(false);

  const editingAction = SHORTCUT_ACTIONS.find((a) => a.id === editingId) || null;

  useEffect(() => {
    if (!editingId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return;
      const combo = normalizeComboFromEvent(e);
      if (!combo) return;
      e.preventDefault();
      e.stopPropagation();
      setCaptured(combo);
      setKeyError('');
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [editingId]);

  const handleSaveShortcut = async () => {
    if (!editingId) return;
    if (!captured) {
      setKeyError('Press Ctrl, Alt, or Shift with a letter or digit.');
      return;
    }
    const norm = captured.toUpperCase().replace(/\s+/g, '');
    if (norm === 'CTRL+K') {
      setKeyError('Ctrl+K is reserved for global search.');
      return;
    }
    const dup = Object.entries(preferences.shortcutKeys).find(
      ([id, val]) => id !== editingId && val.toUpperCase().replace(/\s+/g, '') === norm
    );
    if (dup) {
      const other = SHORTCUT_ACTIONS.find((a) => a.id === dup[0]);
      setKeyError(`Already assigned to ${other?.label || dup[0]}.`);
      return;
    }
    setBusyId(editingId);
    try {
      await onSavePreferences({
        shortcutKeys: { ...preferences.shortcutKeys, [editingId]: captured },
      });
      setEditingId(null);
    } catch (err) {
      setKeyError(err instanceof Error ? err.message : 'Failed to save shortcut.');
    } finally {
      setBusyId(null);
    }
  };

  const handleClearKey = async (actionId: string) => {
    const nextKeys = { ...preferences.shortcutKeys };
    delete nextKeys[actionId];
    setBusyId(actionId);
    try {
      await onSavePreferences({ shortcutKeys: nextKeys });
    } finally {
      setBusyId(null);
    }
  };

  const handleTogglePin = async (actionId: string) => {
    const isPinned = preferences.pinnedShortcutIds.includes(actionId);
    const nextPinned = isPinned
      ? preferences.pinnedShortcutIds.filter((id) => id !== actionId)
      : [...preferences.pinnedShortcutIds, actionId];
    setBusyId(actionId);
    try {
      await onSavePreferences({ pinnedShortcutIds: nextPinned });
    } finally {
      setBusyId(null);
    }
  };

  const handleExportPdf = async () => {
    setPdfBusy(true);
    try {
      await downloadTablePDF({
        filename: 'Silverdesk-Shortcuts.pdf',
        title: 'Shortcuts',
        subtitle: `${preferences.pinnedShortcutIds.length} pinned on dashboard`,
        company,
        columns: [
          { header: 'Quick action', widthRatio: 2.2 },
          { header: 'Keyboard shortcut', widthRatio: 1.4 },
          { header: 'Show on dashboard', widthRatio: 1.2 },
        ],
        rows: SHORTCUT_ACTIONS.map((a) => [
          a.label,
          preferences.shortcutKeys[a.id] || '—',
          preferences.pinnedShortcutIds.includes(a.id) ? 'Yes' : 'No',
        ]),
      });
    } finally {
      setPdfBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="sd-main-heading">Shortcuts</h1>
        <div className="flex items-center gap-2.5">
          <button type="button" onClick={handleExportPdf} disabled={pdfBusy} className="sd-btn sd-btn-secondary">
            <Download size={16} />
            <span>{pdfBusy ? 'Preparing…' : 'Download PDF'}</span>
          </button>
          <button type="button" onClick={() => onNavigate('dashboard')} className="sd-btn sd-btn-primary">
            <LayoutDashboard size={16} />
            <span>Dashboard</span>
          </button>
        </div>
      </div>

      <div className="sd-card overflow-hidden">
        <div className="sd-table-wrap">
          <table className="sd-table">
            <thead>
              <tr>
                <th>Quick action</th>
                <th>Keyboard shortcut</th>
                <th style={{ textAlign: 'right' }}>Show on dashboard</th>
              </tr>
            </thead>
            <tbody>
              {SHORTCUT_ACTIONS.map((action) => {
                const col = SHORTCUT_COLORS[action.color];
                const combo = preferences.shortcutKeys[action.id];
                const pinned = preferences.pinnedShortcutIds.includes(action.id);
                return (
                  <tr key={action.id}>
                    <td>
                      <div className="flex items-center gap-3">
                        <span
                          className="w-8 h-8 rounded-[8px] flex items-center justify-center text-white shrink-0"
                          style={{ background: `linear-gradient(135deg, ${col.from}, ${col.to})` }}
                        >
                          <AppIcon name={action.icon} size={16} strokeWidth={2} />
                        </span>
                        <span className="font-medium text-[#141e35]">{action.label}</span>
                      </div>
                    </td>
                    <td>
                      <div className="sd-shortcut-controls inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingId(action.id);
                            setCaptured(combo || '');
                            setKeyError('');
                          }}
                          className="h-8 px-3 rounded-lg border border-[#e3e8f0] bg-[#f8fafd] hover:bg-[#eaf1ff] hover:border-[#c8d9ff] text-[13px] font-medium text-[#141e35] cursor-pointer"
                        >
                          {combo ? combo.replace(/\+/g, ' + ') : 'Set keys'}
                        </button>
                        {combo && (
                          <button
                            type="button"
                            disabled={busyId === action.id}
                            onClick={() => void handleClearKey(action.id)}
                            aria-label={`Clear shortcut for ${action.label}`}
                            className="w-7 h-7 rounded-md flex items-center justify-center text-[#68758b] hover:bg-[#fff0f2] hover:text-[#be243b] cursor-pointer"
                          >
                            <X size={14} />
                          </button>
                        )}
                      </div>
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={pinned}
                        disabled={busyId === action.id}
                        onClick={() => void handleTogglePin(action.id)}
                        className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors cursor-pointer ${
                          pinned ? 'bg-[#245ef5]' : 'bg-[#d5dde9]'
                        }`}
                      >
                        <span
                          className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                            pinned ? 'translate-x-6' : 'translate-x-1'
                          }`}
                        />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <Modal
        open={Boolean(editingId)}
        onClose={() => setEditingId(null)}
        title="Keyboard shortcut"
        subtitle={editingAction?.label}
        maxWidth="420px"
        footer={
          <>
            <button type="button" onClick={() => setEditingId(null)} className="sd-btn sd-btn-secondary">Cancel</button>
            <button
              type="button"
              onClick={handleSaveShortcut}
              disabled={busyId === editingId}
              className="sd-btn sd-btn-primary"
            >
              Save shortcut
            </button>
          </>
        }
      >
        <div className="py-5 text-center space-y-3">
          <div className="mx-auto w-full py-5 px-4 rounded-xl border-2 border-dashed border-[#c8d5ec] bg-[#f8fafd]">
            <div className="text-[13px] text-[#68758b] mb-1">Press keys now</div>
            <div className="text-[20px] font-bold text-[#141e35] sd-tabular">
              {captured ? captured.replace(/\+/g, ' + ') : 'Ctrl / Alt / Shift + Key'}
            </div>
          </div>
          {keyError && (
            <div className="text-[13px] text-[#be243b] bg-[#fff0f2] border border-[#f5c2c9] rounded-lg px-3 py-2">
              {keyError}
            </div>
          )}
          <p className="text-[12px] text-[#68758b]">Ctrl+K is reserved for global search. Duplicates are rejected.</p>
        </div>
      </Modal>
    </div>
  );
}

import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, GripVertical, Plus, X } from 'lucide-react';
import { DEFAULT_PINNED_IDS, SHORTCUT_ACTIONS, SHORTCUT_COLORS } from '../../shared/constants.ts';
import { AppIcon } from './Icons.tsx';
import { Modal } from './Modal.tsx';

export function CustomizeDashboardModal({
  open,
  onClose,
  pinnedIds,
  onSave,
}: {
  open: boolean;
  onClose: () => void;
  pinnedIds: string[];
  onSave: (nextIds: string[]) => Promise<void>;
}) {
  const [draft, setDraft] = useState<string[]>(pinnedIds);
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (open) {
      setDraft([...pinnedIds]);
      setError('');
    }
  }, [open, pinnedIds]);

  const byId = new Map(SHORTCUT_ACTIONS.map((a) => [a.id, a]));
  const available = SHORTCUT_ACTIONS.filter((a) => !draft.includes(a.id));

  const move = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= draft.length) return;
    const next = [...draft];
    const [item] = next.splice(idx, 1);
    next.splice(target, 0, item);
    setDraft(next);
  };

  const handleDrop = (targetIdx: number) => {
    if (dragIdx === null || dragIdx === targetIdx) {
      setDragIdx(null);
      return;
    }
    const next = [...draft];
    const [moved] = next.splice(dragIdx, 1);
    next.splice(targetIdx, 0, moved);
    setDraft(next);
    setDragIdx(null);
  };

  const handleSave = async () => {
    setSaving(true);
    setError('');
    try {
      await onSave(draft);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save layout.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Customize dashboard"
      subtitle="Reorder, add, or remove pinned quick actions."
      maxWidth="640px"
      footer={
        <>
          <button
            type="button"
            onClick={() => setDraft([...DEFAULT_PINNED_IDS])}
            className="sd-btn sd-btn-secondary mr-auto"
          >
            Defaults
          </button>
          <button type="button" onClick={onClose} className="sd-btn sd-btn-secondary">
            Cancel
          </button>
          <button type="button" onClick={handleSave} disabled={saving} className="sd-btn sd-btn-primary">
            {saving ? 'Saving…' : 'Save layout'}
          </button>
        </>
      }
    >
      {error && (
        <div className="mb-4 rounded-lg bg-[#fff0f2] border border-[#f5c2c9] px-3.5 py-2 text-[13px] text-[#be243b]">
          {error}
        </div>
      )}

      <div className="space-y-6">
        {/* On dashboard */}
        <div>
          <div className="flex items-center justify-between mb-2.5">
            <h3 className="text-[14px] font-semibold text-[#141e35]">
              On dashboard ({draft.length})
            </h3>
            {draft.length > 0 && (
              <button
                type="button"
                onClick={() => setDraft([])}
                className="text-[12.5px] font-medium text-[#be243b] hover:underline cursor-pointer"
              >
                Remove all
              </button>
            )}
          </div>

          {draft.length === 0 ? (
            <div className="border border-dashed border-[#cfd7e3] rounded-xl py-8 text-center text-[13.5px] text-[#68758b]">
              No shortcuts pinned. Add actions from below.
            </div>
          ) : (
            <div className="space-y-1.5">
              {draft.map((id, idx) => {
                const action = byId.get(id);
                if (!action) return null;
                const col = SHORTCUT_COLORS[action.color];
                return (
                  <div
                    key={id}
                    draggable
                    onDragStart={() => setDragIdx(idx)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={() => handleDrop(idx)}
                    className={`flex items-center gap-2.5 p-2 rounded-[10px] border bg-white ${
                      dragIdx === idx ? 'border-[#245ef5] opacity-70' : 'border-[#e3e8f0]'
                    }`}
                  >
                    <GripVertical size={16} className="text-[#9aa6b8] cursor-grab shrink-0" />
                    <span
                      className="w-8 h-8 rounded-[8px] flex items-center justify-center text-white shrink-0"
                      style={{ background: `linear-gradient(135deg, ${col.from}, ${col.to})` }}
                    >
                      <AppIcon name={action.icon} size={16} strokeWidth={2} />
                    </span>
                    <span className="text-[14px] font-medium text-[#141e35] flex-1 truncate">{action.label}</span>
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => move(idx, -1)}
                      aria-label={`Move ${action.label} up`}
                      className="w-7 h-7 rounded-md flex items-center justify-center text-[#68758b] hover:bg-[#f2f5fa] disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
                    >
                      <ArrowUp size={15} />
                    </button>
                    <button
                      type="button"
                      disabled={idx === draft.length - 1}
                      onClick={() => move(idx, 1)}
                      aria-label={`Move ${action.label} down`}
                      className="w-7 h-7 rounded-md flex items-center justify-center text-[#68758b] hover:bg-[#f2f5fa] disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
                    >
                      <ArrowDown size={15} />
                    </button>
                    <button
                      type="button"
                      onClick={() => setDraft(draft.filter((x) => x !== id))}
                      aria-label={`Remove ${action.label}`}
                      className="w-7 h-7 rounded-md flex items-center justify-center text-[#be243b] hover:bg-[#fff0f2] cursor-pointer"
                    >
                      <X size={15} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Available shortcuts */}
        <div>
          <h3 className="text-[14px] font-semibold text-[#141e35] mb-2.5">
            Available shortcuts ({available.length})
          </h3>
          {available.length === 0 ? (
            <div className="text-[13px] text-[#68758b] py-3">All 25 actions are on your dashboard.</div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {available.map((action) => {
                const col = SHORTCUT_COLORS[action.color];
                return (
                  <button
                    key={action.id}
                    type="button"
                    onClick={() => setDraft([...draft, action.id])}
                    className="flex items-center gap-2.5 p-2 rounded-[10px] border border-[#e3e8f0] bg-[#fafbfd] hover:bg-[#eef3fc] hover:border-[#c8d5ec] text-left cursor-pointer transition-colors"
                  >
                    <span
                      className="w-7 h-7 rounded-[7px] flex items-center justify-center text-white shrink-0"
                      style={{ background: `linear-gradient(135deg, ${col.from}, ${col.to})` }}
                    >
                      <AppIcon name={action.icon} size={15} strokeWidth={2} />
                    </span>
                    <span className="text-[13.5px] font-medium text-[#141e35] flex-1 truncate">{action.label}</span>
                    <Plus size={15} className="text-[#245ef5] shrink-0" />
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}

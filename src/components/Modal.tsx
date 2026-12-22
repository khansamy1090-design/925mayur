import { useEffect, type ReactNode } from 'react';
import { X } from 'lucide-react';

export function Modal({
  open,
  onClose,
  title,
  subtitle,
  maxWidth = '560px',
  children,
  footer,
  zIndex = 60,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  maxWidth?: string;
  children: ReactNode;
  footer?: ReactNode;
  zIndex?: number;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 flex items-center justify-center p-3 sm:p-4"
      style={{ zIndex, backgroundColor: 'rgba(15, 25, 45, 0.36)', backdropFilter: 'blur(2px)' }}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="w-full bg-white flex flex-col overflow-hidden"
        style={{
          maxWidth,
          maxHeight: '90dvh',
          borderRadius: '17px',
          border: '1px solid var(--sd-border)',
          boxShadow: '0 20px 55px rgba(20, 30, 53, 0.18)',
        }}
      >
        <div className="flex items-start justify-between gap-3 px-6 py-4 border-b border-[#e3e8f0] shrink-0">
          <div className="min-w-0">
            <h2 className="text-[18px] font-semibold text-[#141e35] leading-snug">{title}</h2>
            {subtitle && <p className="text-[13px] text-[#68758b] mt-0.5">{subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="w-8 h-8 rounded-lg flex items-center justify-center text-[#68758b] hover:bg-[#f2f5fa] hover:text-[#141e35] shrink-0 cursor-pointer"
          >
            <X size={18} strokeWidth={1.9} />
          </button>
        </div>
        <div className="px-6 py-5 overflow-y-auto flex-1">{children}</div>
        {footer && (
          <div className="px-6 py-3.5 border-t border-[#e3e8f0] bg-[#fafbfd] flex flex-wrap items-center justify-end gap-2.5 shrink-0">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

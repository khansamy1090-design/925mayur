import type { InvoiceWhatsAppStatusSummary } from '../../shared/types.ts';

interface BadgeStyle {
  label: string;
  className: string;
}

export function getWhatsAppStatusBadge(summary?: InvoiceWhatsAppStatusSummary | null): BadgeStyle {
  if (!summary) {
    return { label: '—', className: 'text-[#8c96a8]' };
  }
  if (summary.deliveryStatus === 'read') {
    return { label: 'Read', className: 'bg-[#e4f8ee] text-[#00754f]' };
  }
  if (summary.deliveryStatus === 'delivered') {
    return { label: 'Delivered', className: 'bg-[#e4f8ee] text-[#00754f]' };
  }
  if (summary.deliveryStatus === 'sent') {
    return { label: 'Sent', className: 'bg-[#eaf1ff] text-[#215df3]' };
  }
  if (summary.deliveryStatus === 'failed') {
    return { label: 'Failed', className: 'bg-[#fff0f2] text-[#be243b]' };
  }

  switch (summary.status) {
    case 'accepted':
      return { label: 'Accepted', className: 'bg-[#eaf1ff] text-[#215df3]' };
    case 'preview':
      return { label: 'Preview', className: 'bg-[#f1f5f9] text-[#475569]' };
    case 'pending':
      return { label: 'Pending', className: 'bg-[#fff7ea] text-[#9a5b00]' };
    case 'needs_staff_review':
      return { label: 'Needs review', className: 'bg-[#fff2e4] text-[#b45309]' };
    case 'unconfirmed':
      return { label: 'Unconfirmed', className: 'bg-[#fff0f2] text-[#be243b]' };
    case 'duplicate_attempt':
      return { label: 'Duplicate', className: 'bg-[#fff0f2] text-[#be243b]' };
    case 'rejected':
      return { label: 'Rejected', className: 'bg-[#fff0f2] text-[#be243b]' };
    case 'cancelled':
      return { label: 'Cancelled', className: 'bg-[#f1f5f9] text-[#64748b]' };
    default:
      return { label: '—', className: 'text-[#8c96a8]' };
  }
}

export function WhatsAppStatusBadge({
  summary,
  showMode = false,
}: {
  summary?: InvoiceWhatsAppStatusSummary | null;
  showMode?: boolean;
}) {
  if (!summary) {
    return <span className="text-[12.5px] text-[#8c96a8]">—</span>;
  }
  const badge = getWhatsAppStatusBadge(summary);
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <span className={`inline-block px-2 py-0.5 rounded-[6px] text-[12px] font-medium ${badge.className}`}>
        {badge.label}
      </span>
      {showMode && (
        <span className="text-[11px] font-medium uppercase tracking-wide text-[#68758b]">
          {summary.environment}
        </span>
      )}
    </span>
  );
}

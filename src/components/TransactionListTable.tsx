import { useEffect, useState } from 'react';
import { BookUser, Download, Eye, MoreVertical } from 'lucide-react';
import { TRANSACTION_META } from '../../shared/constants.ts';
import { formatBusinessDate, formatGrams, formatINR, toBigInt } from '../../shared/exact.ts';
import type { InvoiceWhatsAppStatusSummary, TransactionRecord } from '../../shared/types.ts';
import { downloadTransactionPDF } from '../lib/pdf.ts';
import { WhatsAppStatusBadge } from './WhatsAppStatusBadge.tsx';

const BADGE_STYLES: Record<'blue' | 'green' | 'orange' | 'purple', string> = {
  blue: 'bg-[#eaf1ff] text-[#215df3]',
  green: 'bg-[#e4f8ee] text-[#00754f]',
  orange: 'bg-[#fff2e4] text-[#b45309]',
  purple: 'bg-[#f1ecff] text-[#6d28d9]',
};

export function TransactionListTable({
  transactions,
  onView,
  onOpenParty,
  emptyText = 'No transactions recorded yet.',
  whatsappStatuses,
}: {
  transactions: TransactionRecord[];
  onView: (tx: TransactionRecord) => void;
  onOpenParty: (partyId: string) => void;
  emptyText?: string;
  whatsappStatuses?: Record<string, InvoiceWhatsAppStatusSummary>;
}) {
  const [menuId, setMenuId] = useState<string | null>(null);
  const [pdfBusyId, setPdfBusyId] = useState<string | null>(null);
  const [pdfError, setPdfError] = useState('');

  useEffect(() => {
    if (!menuId) return;
    const onDoc = () => setMenuId(null);
    document.addEventListener('click', onDoc);
    return () => document.removeEventListener('click', onDoc);
  }, [menuId]);

  const handleDownloadPdf = async (tx: TransactionRecord) => {
    setMenuId(null);
    setPdfError('');
    setPdfBusyId(tx.id);
    try {
      await downloadTransactionPDF(tx);
    } catch (err) {
      setPdfError(err instanceof Error ? err.message : 'PDF export failed. Please try again.');
    } finally {
      setPdfBusyId(null);
    }
  };

  if (transactions.length === 0) {
    return (
      <div className="py-12 text-center text-[14px] text-[#68758b]">{emptyText}</div>
    );
  }

  return (
    <div>
      {pdfError && (
        <div className="m-3 rounded-lg bg-[#fff0f2] border border-[#f5c2c9] px-3 py-2 text-[13px] text-[#be243b]">
          {pdfError}
        </div>
      )}
      <div className="sd-table-wrap">
      <table className="sd-table">
        <thead>
          <tr>
            <th>Reference</th>
            <th>Customer / Party</th>
            <th>Type</th>
            <th>Location</th>
            <th style={{ textAlign: 'right' }}>Silver weight</th>
            <th style={{ textAlign: 'right' }}>Amount</th>
            <th>WhatsApp</th>
            <th>Date</th>
            <th style={{ width: '48px' }}></th>
          </tr>
        </thead>
        <tbody>
          {transactions.map((tx) => {
            const meta = TRANSACTION_META[tx.type];
            const cutMg = toBigInt(tx.rateCutWeightMg);
            const silverMg = toBigInt(tx.totalActualMg) > 0n ? toBigInt(tx.totalActualMg) : toBigInt(tx.fineMg);
            const displaySilver =
              cutMg > 0n
                ? `${formatGrams(cutMg)} cut`
                : silverMg > 0n
                ? formatGrams(silverMg)
                : '—';
            const displayAmount = toBigInt(tx.totalAmountPaise) > 0n ? formatINR(tx.totalAmountPaise) : '—';

            return (
              <tr
                key={tx.id}
                className="sd-row-click"
                onClick={() => onView(tx)}
              >
                <td className="font-semibold text-[#141e35] whitespace-nowrap sd-tabular">
                  {tx.reference}
                  {tx.isReversal && <span className="ml-1.5 text-[11px] text-[#c82034]">(REV)</span>}
                  {tx.reversedByTxId && <span className="ml-1.5 text-[11px] text-[#be243b]">(Reversed)</span>}
                </td>
                <td className="max-w-[200px] truncate text-[#141e35]">
                  {tx.partySnapshot?.name || tx.reasonForExpense || '—'}
                </td>
                <td>
                  <span className={`inline-block px-2 py-0.5 rounded-[6px] text-[12px] font-medium whitespace-nowrap ${BADGE_STYLES[meta.badgeColor]}`}>
                    {meta.badge}
                  </span>
                </td>
                <td className="whitespace-nowrap">{tx.location}</td>
                <td className="text-right sd-tabular whitespace-nowrap">{displaySilver}</td>
                <td className="text-right sd-tabular font-medium text-[#141e35] whitespace-nowrap">{displayAmount}</td>
                <td className="whitespace-nowrap">
                  {tx.type === 'jewellery_sale' ? (
                    <WhatsAppStatusBadge summary={whatsappStatuses?.[tx.id]} />
                  ) : (
                    <span className="text-[12.5px] text-[#8c96a8]">—</span>
                  )}
                </td>
                <td className="whitespace-nowrap sd-tabular text-[#68758b]">{formatBusinessDate(tx.businessDate)}</td>
                <td
                  className="relative text-right"
                  onClick={(e) => {
                    e.stopPropagation();
                  }}
                >
                  <button
                    type="button"
                    aria-label={`Actions for ${tx.reference}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      setMenuId(menuId === tx.id ? null : tx.id);
                    }}
                    className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-[#68758b] hover:bg-[#edf1f7] hover:text-[#141e35] cursor-pointer"
                  >
                    <MoreVertical size={16} />
                  </button>
                  {menuId === tx.id && (
                    <div
                      className="absolute right-4 mt-1 w-[176px] bg-white border border-[#e3e8f0] rounded-[10px] p-1 z-40 text-left"
                      style={{ boxShadow: '0 10px 26px rgba(20, 30, 53, 0.14)' }}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setMenuId(null);
                          onView(tx);
                        }}
                        className="w-full h-8 px-2.5 rounded-md flex items-center gap-2 text-[13px] text-[#455269] hover:bg-[#f4f7fc] hover:text-[#141e35] cursor-pointer"
                      >
                        <Eye size={14} /> View details
                      </button>
                      <button
                        type="button"
                        disabled={pdfBusyId === tx.id}
                        onClick={() => void handleDownloadPdf(tx)}
                        className="w-full h-8 px-2.5 rounded-md flex items-center gap-2 text-[13px] text-[#455269] hover:bg-[#f4f7fc] hover:text-[#141e35] cursor-pointer disabled:opacity-50"
                      >
                        <Download size={14} /> {pdfBusyId === tx.id ? 'Preparing…' : 'Download PDF'}
                      </button>
                      {tx.partyId && (
                        <button
                          type="button"
                          onClick={() => {
                            setMenuId(null);
                            onOpenParty(tx.partyId!);
                          }}
                          className="w-full h-8 px-2.5 rounded-md flex items-center gap-2 text-[13px] text-[#455269] hover:bg-[#f4f7fc] hover:text-[#141e35] cursor-pointer"
                        >
                          <BookUser size={14} /> Party ledger
                        </button>
                      )}
                    </div>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      </div>
    </div>
  );
}

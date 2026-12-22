import { useEffect, useState } from 'react';
import { BookUser, CheckCircle2, Download, RotateCcw } from 'lucide-react';
import { TRANSACTION_META } from '../../shared/constants.ts';
import {
  divRoundHalfUp,
  formatBusinessDate,
  formatGrams,
  formatINR,
  formatISTTime,
  formatPurity,
  formatRatePerGram,
  toBigInt,
} from '../../shared/exact.ts';
import type {
  InvoiceWhatsAppStatusSummary,
  PartyBalanceBreakdown,
  TransactionRecord,
} from '../../shared/types.ts';
import { DiamondMark } from './DiamondMark.tsx';
import { downloadTransactionPDF } from '../lib/pdf.ts';
import { Modal } from './Modal.tsx';
import { WhatsAppStatusBadge } from './WhatsAppStatusBadge.tsx';

export function DocumentPreviewModal({
  open,
  onClose,
  tx,
  savedMode,
  workspaceMode,
  afterBalance,
  whatsappStatus,
  canReverse,
  onOpenPartyLedger,
  onReverse,
}: {
  open: boolean;
  onClose: () => void;
  tx: TransactionRecord | null;
  savedMode?: boolean;
  workspaceMode: 'supabase' | 'local_preview';
  afterBalance?: PartyBalanceBreakdown;
  whatsappStatus?: InvoiceWhatsAppStatusSummary | null;
  canReverse: boolean;
  onOpenPartyLedger: (partyId: string) => void;
  onReverse: (txId: string, reason: string) => Promise<void>;
}) {
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdfError, setPdfError] = useState('');
  const [showRev, setShowRev] = useState(false);
  const [revReason, setRevReason] = useState('');
  const [revBusy, setRevBusy] = useState(false);
  const [revError, setRevError] = useState('');

  useEffect(() => {
    setShowRev(false);
    setRevReason('');
    setRevError('');
    setPdfError('');
  }, [tx?.id, open]);

  if (!tx) return null;

  const isInvoice = tx.type === 'jewellery_purchase' || tx.type === 'jewellery_sale';
  const titleText =
    tx.type === 'jewellery_purchase'
      ? `Purchase invoice · ${tx.reference}`
      : tx.type === 'jewellery_sale'
      ? `Sales invoice · ${tx.reference}`
      : `${TRANSACTION_META[tx.type].meaning} · ${tx.reference}`;

  const hasWeighted = toBigInt(tx.totalActualMg) > 0n;
  const hasUnpriced = toBigInt(tx.unpricedActualMg) > 0n;
  const hasPriced = tx.lines.some((l) => l.billingMethod === 'By weight' && l.silverRateEntered);
  const isMixed = hasWeighted && hasUnpriced && hasPriced;
  const weightRed = hasWeighted && hasUnpriced && !hasPriced;

  const handleDownload = async () => {
    setPdfBusy(true);
    setPdfError('');
    try {
      await downloadTransactionPDF(tx, afterBalance);
    } catch (err) {
      setPdfError(err instanceof Error ? err.message : 'PDF export failed.');
    } finally {
      setPdfBusy(false);
    }
  };

  const handleReverse = async () => {
    if (!revReason.trim()) {
      setRevError('Enter a reason for reversing this posted entry.');
      return;
    }
    setRevBusy(true);
    setRevError('');
    try {
      await onReverse(tx.id, revReason.trim());
      setShowRev(false);
      setRevReason('');
      onClose();
    } catch (err) {
      setRevError(err instanceof Error ? err.message : 'Reversal failed.');
    } finally {
      setRevBusy(false);
    }
  };

  const co = tx.companySnapshot;
  const p = tx.partySnapshot;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={titleText}
      subtitle={`${formatBusinessDate(tx.businessDate)} · ${formatISTTime(tx.createdAt)} · ${tx.location}`}
      maxWidth="840px"
      footer={
        <>
          {canReverse && !tx.isReversal && !tx.reversedByTxId && (
            <button
              type="button"
              onClick={() => setShowRev((v) => !v)}
              className="sd-btn sd-btn-danger mr-auto"
            >
              <RotateCcw size={15} />
              Reverse entry
            </button>
          )}
          {tx.partyId && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenPartyLedger(tx.partyId!);
              }}
              className="sd-btn sd-btn-secondary"
            >
              <BookUser size={16} />
              Party ledger
            </button>
          )}
          <button type="button" onClick={onClose} className="sd-btn sd-btn-secondary">
            Close
          </button>
          <button type="button" onClick={handleDownload} disabled={pdfBusy} className="sd-btn sd-btn-primary">
            <Download size={16} />
            {pdfBusy ? 'Preparing…' : 'Download PDF'}
          </button>
        </>
      }
    >
      {savedMode && (
        <div
          className={`mb-4 rounded-xl px-4 py-2.5 flex items-center gap-2 text-[13.5px] font-medium ${
            workspaceMode === 'supabase'
              ? 'bg-[#e4f8ee] text-[#00754f] border border-[#b9ecd2]'
              : 'bg-[#fff7ea] text-[#9a5b00] border border-[#f5d7a3]'
          }`}
        >
          <CheckCircle2 size={17} />
          <span>
            {workspaceMode === 'supabase'
              ? 'Saved to Supabase'
              : 'Saved in local preview (isolated empty book)'}
          </span>
        </div>
      )}

      {pdfError && (
        <div className="mb-3 rounded-lg bg-[#fff0f2] border border-[#f5c2c9] px-3 py-2 text-[13px] text-[#be243b]">
          {pdfError}
        </div>
      )}

      {showRev && (
        <div className="mb-4 rounded-xl border border-[#f5c2c9] bg-[#fff5f6] p-4 space-y-2.5">
          <div className="text-[13.5px] font-semibold text-[#be243b]">Owner-authorised reversal</div>
          <p className="text-[12.5px] text-[#68758b]">
            Posted entries are immutable. Reversing creates a compensating reversal entry and preserves full history.
          </p>
          <input
            className="sd-input"
            placeholder="Reason for reversal (required)"
            value={revReason}
            onChange={(e) => setRevReason(e.target.value)}
          />
          {revError && <div className="text-[12.5px] text-[#be243b]">{revError}</div>}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setShowRev(false)} className="sd-btn sd-btn-secondary !h-9">Cancel</button>
            <button type="button" onClick={handleReverse} disabled={revBusy} className="sd-btn sd-btn-danger !h-9">
              {revBusy ? 'Reversing…' : 'Confirm reversal'}
            </button>
          </div>
        </div>
      )}

      {/* Printable canonical sheet preview */}
      <div className="border border-[#e3e8f0] rounded-[12px] overflow-hidden bg-white">
        <div className="h-1 bg-[#245ef5]" />
        <div className="p-4 sm:p-6 space-y-4">
          {/* Company heading */}
          <div className="flex flex-wrap items-start justify-between gap-4 pb-3 border-b border-[#e3e8f0]">
            <div className="flex items-start gap-3">
              {co?.logoDataUrl ? (
                <img src={co.logoDataUrl} alt="" className="w-11 h-11 object-contain rounded" />
              ) : (
                <DiamondMark size={40} />
              )}
              <div>
                <div className="text-[16px] font-bold text-[#141e35]">{co?.companyName || 'My showroom'}</div>
                {co?.address && <div className="text-[12.5px] text-[#455269] whitespace-pre-line">{co.address}</div>}
                <div className="text-[12px] text-[#68758b] mt-0.5">
                  {[co?.mobile ? `Ph: ${co.mobile}` : '', co?.email || '', co?.gstin ? `GSTIN: ${co.gstin}` : '']
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              </div>
            </div>
            <div className="text-right">
              <div className="text-[15px] font-bold text-[#141e35]">{titleText}</div>
              <div className="text-[12.5px] text-[#68758b]">
                {formatBusinessDate(tx.businessDate)} · {formatISTTime(tx.createdAt)} · {tx.location}
              </div>
              {tx.isReversal && (
                <div className="text-[12px] font-semibold text-[#c82034] mt-1">
                  REVERSAL: {tx.reversalReason}
                </div>
              )}
              {tx.reversedByTxId && (
                <div className="text-[12px] font-semibold text-[#be243b] mt-1">Reversed</div>
              )}
            </div>
          </div>

          {/* Party details */}
          {p && (
            <div className="rounded-lg bg-[#f8fafd] border border-[#e3e8f0] px-4 py-2.5 text-[13px]">
              <div className="font-semibold text-[#141e35]">
                {p.name} <span className="text-[#68758b] font-normal">· {p.code}</span>
              </div>
              <div className="text-[#455269] mt-0.5">
                {[p.mobile, p.city, p.gstin ? `GSTIN: ${p.gstin}` : ''].filter(Boolean).join(' · ')}
              </div>
              {p.address && <div className="text-[#68758b] text-[12.5px]">{p.address}</div>}
            </div>
          )}

          {isInvoice ? (
            <>
              <div className="sd-table-wrap border border-[#e3e8f0] rounded-lg">
                <table className="w-full text-[13px] border-collapse">
                  <thead>
                    <tr className="bg-[#eaf1ff] text-[#141e35]">
                      <th className="py-2 px-2.5 text-left font-semibold" style={{ width: '18%' }}>Category</th>
                      <th className="py-2 px-2 text-right font-semibold" style={{ width: '7%' }}>Qty</th>
                      <th className="py-2 px-2 text-right font-semibold" style={{ width: '13%' }}>Gross</th>
                      <th className="py-2 px-2 text-right font-semibold" style={{ width: '14%' }}>Actual silver</th>
                      <th className="py-2 px-2 text-right font-semibold" style={{ width: '14%' }}>Fine silver</th>
                      <th className="py-2 px-2 text-right font-semibold" style={{ width: '18%' }}>Making charges</th>
                      <th className="py-2 px-2.5 text-right font-semibold" style={{ width: '16%' }}>Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tx.lines.map((line) => (
                      <tr key={line.id} className="border-t border-[#e3e8f0] align-top">
                        <td colSpan={7} className="p-0">
                          <div className="flex items-center py-2 px-2.5 font-medium text-[#141e35]">
                            <div style={{ width: '18%' }} className="pr-1">{line.categorySnapshot || line.itemName}</div>
                            <div style={{ width: '7%' }} className="text-right sd-tabular">{line.qty}</div>
                            <div style={{ width: '13%' }} className="text-right sd-tabular">{line.billingMethod === 'By weight' ? formatGrams(line.grossMg) : '—'}</div>
                            <div style={{ width: '14%' }} className="text-right sd-tabular">{line.billingMethod === 'By weight' ? formatGrams(line.actualMg) : '—'}</div>
                            <div style={{ width: '14%' }} className="text-right sd-tabular">{line.billingMethod === 'By weight' ? formatGrams(line.fineMg) : '—'}</div>
                            <div style={{ width: '18%' }} className="text-right sd-tabular">
                              {line.billingMethod === 'By weight' && toBigInt(line.makingRateScaled) > 0n
                                ? formatRatePerGram(line.makingRateScaled)
                                : '—'}
                            </div>
                            <div style={{ width: '16%' }} className="text-right sd-tabular font-semibold">{formatINR(line.lineTotalPaise)}</div>
                          </div>
                          {line.billingMethod === 'By weight' && line.packets.length > 0 && (
                            <div className="bg-[#f6f8fc] border-t border-[#edf1f7] px-5 py-1.5 space-y-0.5 text-[12px] text-[#455269]">
                              {line.packets.map((pkt) => (
                                <div key={pkt.id} className="sd-tabular">
                                  {(pkt.presetName && pkt.presetName.trim()) || 'Packet'} · {pkt.count} × {formatGrams(pkt.weightEachMg)} = {formatGrams(pkt.totalMg)}
                                </div>
                              ))}
                              <div className="font-semibold text-[#141e35] sd-tabular">
                                Packet total {formatGrams(line.packetTotalMg)}
                              </div>
                            </div>
                          )}
                          {line.billingMethod === 'Per piece' && (
                            <div className="bg-[#f6f8fc] border-t border-[#edf1f7] px-5 py-1.5 text-[12px] text-[#455269] sd-tabular">
                              Per piece · {line.qty} × {formatINR(line.unitPricePaise)} = {formatINR(line.pieceAmountPaise)}
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {(tx.remarks || co?.invoiceNote) && (
                <div className="text-[12.5px] text-[#68758b] space-y-0.5">
                  {tx.remarks && <div><span className="font-medium text-[#455269]">Remarks:</span> {tx.remarks}</div>}
                  {co?.invoiceNote && <div><span className="font-medium text-[#455269]">Note:</span> {co.invoiceNote}</div>}
                </div>
              )}

              {/* Breakdown */}
              <div className="grid grid-cols-1 sm:grid-cols-2 border border-[#e3e8f0] rounded-lg overflow-hidden text-[13px] bg-[#fafbfd]">
                <div className="p-3.5 space-y-1.5 sm:border-r border-[#e3e8f0]">
                  <div className="flex justify-between"><span className="text-[#68758b]">Gross weight</span><span className="font-medium sd-tabular text-[#141e35]">{formatGrams(tx.grossMg)}</span></div>
                  <div className="flex justify-between"><span className="text-[#68758b]">Packet weight</span><span className="font-medium sd-tabular text-[#141e35]">{formatGrams(tx.packetTotalMg)}</span></div>
                  <div className="flex justify-between"><span className="text-[#68758b]">Fine silver</span><span className="font-medium sd-tabular text-[#141e35]">{formatGrams(tx.fineMg)}</span></div>
                </div>
                <div className="p-3.5 space-y-1.5 border-t sm:border-t-0 border-[#e3e8f0]">
                  <div className="flex justify-between"><span className="text-[#68758b]">Silver amount</span><span className="font-medium sd-tabular text-[#141e35]">{formatINR(tx.silverAmountPaise)}</span></div>
                  <div className="flex justify-between"><span className="text-[#68758b]">Making charges</span><span className="font-medium sd-tabular text-[#141e35]">{formatINR(tx.makingChargesPaise)}</span></div>
                  <div className="flex justify-between"><span className="text-[#68758b]">Per-piece amount</span><span className="font-medium sd-tabular text-[#141e35]">{formatINR(tx.pieceAmountPaise)}</span></div>
                </div>
              </div>

              {isMixed && (
                <div className="rounded-lg border border-[#c82034] bg-[#ffedf0] px-4 py-2 text-[13px] font-semibold text-[#c82034] sd-tabular">
                  Silver billed by weight: {formatGrams(tx.unpricedActualMg)} actual · {formatGrams(tx.unpricedFineMg)} fine due
                </div>
              )}

              {/* Final two total cells together */}
              <div className="sd-totals-band border border-[#e3e8f0] rounded-lg overflow-hidden">
                <div
                  className="p-4"
                  style={{
                    background: weightRed ? '#ffedf0' : '#f6f8fb',
                    borderTop: `3px solid ${weightRed ? '#c82034' : '#9aa6b8'}`,
                  }}
                >
                  <div className="text-[12px] font-medium" style={{ color: weightRed ? '#c82034' : '#455269' }}>
                    Total silver weight
                  </div>
                  <div className="text-[22px] font-bold sd-tabular mt-0.5" style={{ color: weightRed ? '#c82034' : '#141e35' }}>
                    {formatGrams(tx.totalActualMg)}
                  </div>
                </div>
                <div
                  className="p-4"
                  style={{
                    background: '#ffedf0',
                    borderTop: '3px solid #c82034',
                  }}
                >
                  <div className="text-[12px] font-medium text-[#c82034]">Total amount</div>
                  <div className="text-[22px] font-bold sd-tabular mt-0.5 text-[#c82034]">
                    {formatINR(tx.totalAmountPaise)}
                  </div>
                </div>
              </div>
            </>
          ) : (
            <div className="border border-[#e3e8f0] rounded-lg overflow-hidden text-[13.5px]">
              {[
                ['Transaction', TRANSACTION_META[tx.type].meaning],
                tx.reasonForExpense ? ['Reason for expense', tx.reasonForExpense] : null,
                tx.paymentMode ? ['Payment mode', tx.paymentMode] : null,
                toBigInt(tx.grossMg) > 0n ? ['Gross silver', formatGrams(tx.grossMg)] : null,
                toBigInt(tx.grossMg) > 0n && toBigInt(tx.fineMg) > 0n
                  ? ['Purity / touch', formatPurity(divRoundHalfUp(toBigInt(tx.fineMg) * 100000n, toBigInt(tx.grossMg)))]
                  : null,
                toBigInt(tx.fineMg) > 0n ? ['Fine silver', formatGrams(tx.fineMg)] : null,
                toBigInt(tx.rateCutWeightMg) > 0n ? ['Rate cut rate', formatRatePerGram(tx.rateCutRateScaled)] : null,
                toBigInt(tx.rateCutWeightMg) > 0n ? ['Rate cut weight', formatGrams(tx.rateCutWeightMg)] : null,
                toBigInt(tx.pricedSilverPaidPaise) > 0n ? ['Priced silver (₹)', formatINR(tx.pricedSilverPaidPaise)] : null,
                toBigInt(tx.makingChargesPaise) > 0n ? ['Making charges', formatINR(tx.makingChargesPaise)] : null,
                toBigInt(tx.pieceAmountPaise) > 0n ? ['Per-piece amount', formatINR(tx.pieceAmountPaise)] : null,
                toBigInt(tx.courierPaise) > 0n ? ['Courier charges', formatINR(tx.courierPaise)] : null,
                toBigInt(tx.physicalFineInMg) > 0n ? ['Silver in (physical)', `+${formatGrams(tx.physicalFineInMg)}`] : null,
                toBigInt(tx.physicalFineOutMg) > 0n ? ['Silver out (physical)', `-${formatGrams(tx.physicalFineOutMg)}`] : null,
                toBigInt(tx.cashInPaise) > 0n ? ['Cash in', `+${formatINR(tx.cashInPaise)}`] : null,
                toBigInt(tx.cashOutPaise) > 0n ? ['Cash out', `-${formatINR(tx.cashOutPaise)}`] : null,
                tx.remarks ? ['Remarks', tx.remarks] : null,
              ]
                .filter((x): x is [string, string] => Boolean(x))
                .map(([k, v]) => (
                  <div key={k} className="flex justify-between gap-4 px-4 py-2.5 border-b last:border-b-0 border-[#edf1f7]">
                    <span className="text-[#68758b]">{k}</span>
                    <span className="font-semibold text-[#141e35] text-right sd-tabular">{v}</span>
                  </div>
                ))}
            </div>
          )}

          {tx.type === 'jewellery_sale' && (
            <div className="rounded-lg bg-[#f6f8fc] border border-[#e3e8f0] px-4 py-3 text-[12.5px] space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-semibold text-[#141e35]">WhatsApp delivery status</div>
                <WhatsAppStatusBadge summary={whatsappStatus} showMode />
              </div>
              {!whatsappStatus ? (
                <div className="text-[#68758b]">
                  No WhatsApp dispatch recorded for this invoice yet. Automation stays disabled until configured in Settings.
                </div>
              ) : (
                <div className="flex flex-wrap gap-x-6 gap-y-1 text-[#455269] sd-tabular">
                  {whatsappStatus.providerMessageId && (
                    <span>Message ID: <strong className="text-[#141e35]">{whatsappStatus.providerMessageId}</strong></span>
                  )}
                  <span>Attempts: <strong className="text-[#141e35]">{whatsappStatus.attempts}</strong></span>
                  <span>
                    Updated: <strong className="text-[#141e35]">
                      {formatBusinessDate((whatsappStatus.deliveryStatusAt || whatsappStatus.updatedAt).slice(0, 10))} · {formatISTTime(whatsappStatus.deliveryStatusAt || whatsappStatus.updatedAt)}
                    </strong>
                  </span>
                  {(whatsappStatus.deliveryErrorCode || whatsappStatus.lastErrorCode) && (
                    <span className="text-[#be243b]">
                      Error: <strong>{whatsappStatus.deliveryErrorCode || whatsappStatus.lastErrorCode}</strong>
                    </span>
                  )}
                  {whatsappStatus.staffReviewReason && (
                    <span className="text-[#b45309]">
                      Reason: <strong>{whatsappStatus.staffReviewReason}</strong>
                    </span>
                  )}
                  {whatsappStatus.reconciliationRequired && (
                    <span className="w-full text-[#be243b] font-medium">
                      {whatsappStatus.reconciliationNote}
                    </span>
                  )}
                </div>
              )}
            </div>
          )}

          {afterBalance && tx.partyId && (
            <div className="rounded-lg bg-[#f6f8fc] border border-[#e3e8f0] px-4 py-3 text-[12.5px]">
              <div className="font-semibold text-[#141e35] mb-1.5">Party balance after this entry</div>
              <div className="flex flex-wrap gap-x-6 gap-y-1 sd-tabular">
                <span>Fine silver: <strong className="text-[#141e35]">{formatGrams(afterBalance.fineMg)}</strong></span>
                {toBigInt(afterBalance.silverAmountPaise) !== 0n && (
                  <span>Silver amount: <strong className="text-[#141e35]">{formatINR(afterBalance.silverAmountPaise)}</strong></span>
                )}
                <span>Making: <strong className="text-[#141e35]">{formatINR(afterBalance.makingPaise)}</strong></span>
                {toBigInt(afterBalance.piecePaise) !== 0n && (
                  <span>Per piece: <strong className="text-[#141e35]">{formatINR(afterBalance.piecePaise)}</strong></span>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}

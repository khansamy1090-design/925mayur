import { useMemo, useState } from 'react';
import { Download, Search } from 'lucide-react';
import {
  computeFinancialSummary,
  computeRateCutReport,
  computeStockSummary,
  sortTransactionsNewestFirst,
} from '../../shared/accounting.ts';
import { TRANSACTION_META } from '../../shared/constants.ts';
import {
  formatBusinessDate,
  formatGrams,
  formatINR,
  formatRatePerGram,
  getMonthStartIST,
  getTodayIST,
  toBigInt,
} from '../../shared/exact.ts';
import type {
  CompanyProfile,
  InvoiceWhatsAppStatusSummary,
  ItemMaster,
  LocationScope,
  TransactionRecord,
  TransactionType,
} from '../../shared/types.ts';
import { DateRangeSelector, DateSelector } from '../components/DateControls.tsx';
import { TransactionListTable } from '../components/TransactionListTable.tsx';
import { downloadTablePDF } from '../lib/pdf.ts';

function exportTxList(title: string, subtitle: string, filename: string, company: CompanyProfile, txs: TransactionRecord[]) {
  return downloadTablePDF({
    filename,
    title,
    subtitle,
    company,
    columns: [
      { header: 'Reference', widthRatio: 0.95 },
      { header: 'Date', widthRatio: 0.95 },
      { header: 'Party / Reason', widthRatio: 1.5 },
      { header: 'Type', widthRatio: 1.0 },
      { header: 'Location', widthRatio: 0.9 },
      { header: 'Fine silver', align: 'right', widthRatio: 0.95 },
      { header: 'Amount', align: 'right', widthRatio: 1.0 },
    ],
    rows: txs.map((t) => {
      const f = toBigInt(t.rateCutWeightMg) > 0n ? `${formatGrams(t.rateCutWeightMg)} cut` : toBigInt(t.fineMg) > 0n ? formatGrams(t.fineMg) : '—';
      return [
        t.reference,
        formatBusinessDate(t.businessDate),
        t.partySnapshot?.name || t.reasonForExpense || '—',
        TRANSACTION_META[t.type].badge,
        t.location,
        f,
        toBigInt(t.totalAmountPaise) > 0n ? formatINR(t.totalAmountPaise) : '—',
      ];
    }),
  });
}

export function DailyReportsPage({
  transactions,
  items,
  company,
  locationScope,
  whatsappStatuses,
  onViewTransaction,
  onOpenParty,
}: {
  transactions: TransactionRecord[];
  items: ItemMaster[];
  company: CompanyProfile;
  locationScope: LocationScope;
  whatsappStatuses?: Record<string, InvoiceWhatsAppStatusSummary>;
  onViewTransaction: (tx: TransactionRecord) => void;
  onOpenParty: (partyId: string) => void;
}) {
  const [date, setDate] = useState(getTodayIST());
  const [tab, setTab] = useState<'Sales' | 'Inwards' | 'Outwards' | 'Remaining stock' | 'Rate cuts'>('Sales');
  const [pdfBusy, setPdfBusy] = useState(false);

  const dayTxs = useMemo(
    () =>
      sortTransactionsNewestFirst(
        transactions.filter(
          (t) => t.businessDate === date && (locationScope === 'All locations' || t.location === locationScope)
        )
      ),
    [transactions, date, locationScope]
  );

  const sales = dayTxs.filter((t) => t.type === 'jewellery_sale');
  const inwards = dayTxs.filter((t) =>
    ['jewellery_purchase', 'physical_silver_received', 'cash_against_silver_received', 'advance_deposit', 'making_received', 'piece_received'].includes(t.type)
  );
  const outwards = dayTxs.filter((t) =>
    ['jewellery_sale', 'physical_silver_given', 'cash_against_silver_paid', 'advance_payment', 'making_transferred', 'piece_transferred', 'pure_silver_return', 'expense'].includes(t.type)
  );
  const stock = useMemo(() => computeStockSummary(transactions, items, { asOfDate: date, locationScope }), [transactions, items, date, locationScope]);
  const rc = useMemo(() => computeRateCutReport(transactions, { fromDate: date, toDate: date, locationScope }), [transactions, date, locationScope]);

  const exportPdf = async () => {
    setPdfBusy(true);
    try {
      const sub = `${locationScope} · ${formatBusinessDate(date)}`;
      if (tab === 'Remaining stock') {
        await downloadTablePDF({
          filename: `Daily-remaining-stock-${date}.pdf`,
          title: 'Daily reports · Remaining stock',
          subtitle: sub,
          company,
          columns: [
            { header: 'Item', widthRatio: 1.8 },
            { header: 'Item code', widthRatio: 1.1 },
            { header: 'Category', widthRatio: 1.2 },
            { header: 'Quantity', align: 'right', widthRatio: 0.8 },
            { header: 'Actual silver', align: 'right', widthRatio: 1.1 },
            { header: 'Fine silver', align: 'right', widthRatio: 1.1 },
          ],
          rows: stock.map((r) => [r.itemName, r.itemCode, r.category || '—', String(r.qty), formatGrams(r.actualMg), formatGrams(r.fineMg)]),
        });
      } else if (tab === 'Rate cuts') {
        await downloadTablePDF({
          filename: `Daily-rate-cuts-${date}.pdf`,
          title: 'Daily reports · Rate cuts',
          subtitle: sub,
          company,
          summaryCards: [
            { label: rc.openingPendingMg < 0n ? 'Opening excess' : 'Opening pending', value: formatGrams(rc.openingPendingMg < 0n ? -rc.openingPendingMg : rc.openingPendingMg) },
            { label: 'Rate cuts in', value: formatGrams(rc.cutsInMg) },
            { label: 'Rate cuts paid', value: formatGrams(rc.cutsPaidMg) },
            { label: rc.closingPendingMg < 0n ? 'Excess cut' : 'Pending rate cut', value: formatGrams(rc.closingPendingMg < 0n ? -rc.closingPendingMg : rc.closingPendingMg) },
          ],
          columns: [
            { header: 'Date', widthRatio: 1.0 },
            { header: 'Reference', widthRatio: 1.0 },
            { header: 'Party / Reason', widthRatio: 1.5 },
            { header: 'Rate (₹/g)', align: 'right', widthRatio: 1.0 },
            { header: 'Rate cuts in', align: 'right', widthRatio: 1.0 },
            { header: 'Rate cuts paid', align: 'right', widthRatio: 1.0 },
            { header: 'Net pending', align: 'right', widthRatio: 1.0 },
          ],
          rows: rc.rows.map((r) => [
            formatBusinessDate(r.businessDate),
            r.reference,
            r.partyOrReason,
            formatRatePerGram(r.rateScaled),
            toBigInt(r.cutsInMg) > 0n ? formatGrams(r.cutsInMg) : '—',
            toBigInt(r.cutsPaidMg) > 0n ? formatGrams(r.cutsPaidMg) : '—',
            formatGrams(r.netPendingMg),
          ]),
        });
      } else {
        const list = tab === 'Sales' ? sales : tab === 'Inwards' ? inwards : outwards;
        await exportTxList(`Daily reports · ${tab}`, sub, `Daily-${tab}-${date}.pdf`, company, list);
      }
    } finally {
      setPdfBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="sd-main-heading">Daily reports</h1>
        <div className="flex flex-wrap items-center gap-2.5">
          <DateSelector value={date} onChange={setDate} />
          <button type="button" onClick={exportPdf} disabled={pdfBusy} className="sd-btn sd-btn-secondary">
            <Download size={16} />
            <span>{pdfBusy ? 'Preparing…' : 'Download PDF'}</span>
          </button>
        </div>
      </div>

      <div className="flex items-center gap-1 border-b border-[#e3e8f0] overflow-x-auto">
        {(['Sales', 'Inwards', 'Outwards', 'Remaining stock', 'Rate cuts'] as const).map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            className={`px-4 py-2.5 text-[14px] font-medium border-b-2 whitespace-nowrap cursor-pointer ${
              tab === t ? 'border-[#245ef5] text-[#215df3]' : 'border-transparent text-[#68758b] hover:text-[#141e35]'
            }`}
          >
            {t}
          </button>
        ))}
      </div>

      <div className="sd-card overflow-hidden">
        {tab === 'Sales' && <TransactionListTable transactions={sales} whatsappStatuses={whatsappStatuses} onView={onViewTransaction} onOpenParty={onOpenParty} emptyText="No sales on this day." />}
        {tab === 'Inwards' && <TransactionListTable transactions={inwards} whatsappStatuses={whatsappStatuses} onView={onViewTransaction} onOpenParty={onOpenParty} emptyText="No inward activity on this day." />}
        {tab === 'Outwards' && <TransactionListTable transactions={outwards} whatsappStatuses={whatsappStatuses} onView={onViewTransaction} onOpenParty={onOpenParty} emptyText="No outward activity on this day." />}
        {tab === 'Remaining stock' && (
          <div className="sd-table-wrap">
            {stock.length === 0 ? (
              <div className="py-12 text-center text-[14px] text-[#68758b]">No stock items recorded.</div>
            ) : (
              <table className="sd-table">
                <thead>
                  <tr>
                    <th>Item</th><th>Item code</th><th>Category</th>
                    <th style={{ textAlign: 'right' }}>Quantity</th>
                    <th style={{ textAlign: 'right' }}>Actual silver</th>
                    <th style={{ textAlign: 'right' }}>Fine silver</th>
                  </tr>
                </thead>
                <tbody>
                  {stock.map((s) => (
                    <tr key={s.itemId}>
                      <td className="font-semibold text-[#141e35]">{s.itemName}</td>
                      <td className="sd-tabular">{s.itemCode}</td>
                      <td>{s.category || '—'}</td>
                      <td className="text-right sd-tabular">{s.qty}</td>
                      <td className="text-right sd-tabular">{formatGrams(s.actualMg)}</td>
                      <td className="text-right sd-tabular font-semibold text-[#141e35]">{formatGrams(s.fineMg)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
        {tab === 'Rate cuts' && (
          <div className="p-4 space-y-4">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-[13px] sd-tabular">
              <div className="p-3 rounded-lg bg-[#f8fafd] border border-[#e3e8f0]"><div className="text-[#68758b]">{rc.openingPendingMg < 0n ? 'Opening excess' : 'Opening pending'}</div><div className="font-bold text-[#141e35] text-[16px]">{formatGrams(rc.openingPendingMg < 0n ? -rc.openingPendingMg : rc.openingPendingMg)}</div></div>
              <div className="p-3 rounded-lg bg-[#f8fafd] border border-[#e3e8f0]"><div className="text-[#68758b]">Rate cuts in</div><div className="font-bold text-[#141e35] text-[16px]">{formatGrams(rc.cutsInMg)}</div></div>
              <div className="p-3 rounded-lg bg-[#f8fafd] border border-[#e3e8f0]"><div className="text-[#68758b]">Rate cuts paid</div><div className="font-bold text-[#141e35] text-[16px]">{formatGrams(rc.cutsPaidMg)}</div></div>
              <div className="p-3 rounded-lg bg-[#f8fafd] border border-[#e3e8f0]"><div className="text-[#68758b]">{rc.closingPendingMg < 0n ? 'Excess cut' : 'Pending rate cut'}</div><div className="font-bold text-[#141e35] text-[16px]">{formatGrams(rc.closingPendingMg < 0n ? -rc.closingPendingMg : rc.closingPendingMg)}</div></div>
            </div>
            {rc.rows.length === 0 ? (
              <div className="py-8 text-center text-[14px] text-[#68758b]">No rate cuts on this day.</div>
            ) : (
              <div className="sd-table-wrap">
                <table className="sd-table">
                  <thead>
                    <tr>
                      <th>Date</th><th>Reference</th><th>Party / Reason</th>
                      <th style={{ textAlign: 'right' }}>Rate (₹/g)</th>
                      <th style={{ textAlign: 'right' }}>Rate cuts in</th>
                      <th style={{ textAlign: 'right' }}>Rate cuts paid</th>
                      <th style={{ textAlign: 'right' }}>Net pending</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rc.rows.map((r) => (
                      <tr key={r.txId}>
                        <td className="sd-tabular">{formatBusinessDate(r.businessDate)}</td>
                        <td className="font-semibold text-[#141e35] sd-tabular">{r.reference}</td>
                        <td>{r.partyOrReason}</td>
                        <td className="text-right sd-tabular">{formatRatePerGram(r.rateScaled)}</td>
                        <td className="text-right sd-tabular">{toBigInt(r.cutsInMg) > 0n ? formatGrams(r.cutsInMg) : '—'}</td>
                        <td className="text-right sd-tabular">{toBigInt(r.cutsPaidMg) > 0n ? formatGrams(r.cutsPaidMg) : '—'}</td>
                        <td className="text-right sd-tabular font-semibold text-[#141e35]">{formatGrams(r.netPendingMg)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export function FinancialReportsPage({
  transactions,
  items,
  company,
  locationScope,
  whatsappStatuses,
  onViewTransaction,
  onOpenParty,
}: {
  transactions: TransactionRecord[];
  items: ItemMaster[];
  company: CompanyProfile;
  locationScope: LocationScope;
  whatsappStatuses?: Record<string, InvoiceWhatsAppStatusSummary>;
  onViewTransaction: (tx: TransactionRecord) => void;
  onOpenParty: (partyId: string) => void;
}) {
  const today = getTodayIST();
  const [fromDate, setFromDate] = useState(getMonthStartIST(today));
  const [toDate, setToDate] = useState(today);
  const [tab, setTab] = useState<'Summary' | 'Sales' | 'Purchases' | 'Payments' | 'Expenses' | 'Rate cuts' | 'Remaining stock'>('Summary');
  const [pdfBusy, setPdfBusy] = useState(false);

  const fin = useMemo(
    () => computeFinancialSummary(transactions, { fromDate, toDate, locationScope }),
    [transactions, fromDate, toDate, locationScope]
  );
  const rc = useMemo(() => computeRateCutReport(transactions, { fromDate, toDate, locationScope }), [transactions, fromDate, toDate, locationScope]);
  const stock = useMemo(() => computeStockSummary(transactions, items, { asOfDate: toDate, locationScope }), [transactions, items, toDate, locationScope]);

  const summaryRows: [string, string][] = [
    ['Sales invoiced', formatINR(fin.salesInvoicedPaise)],
    ['Purchases invoiced', formatINR(fin.purchasesInvoicedPaise)],
    ['Making charged on sales', formatINR(fin.makingOnSalesPaise)],
    ['Expenses', formatINR(fin.expensesPaise)],
    ['Cash in', formatINR(fin.cashInPaise)],
    ['Cash out (including expenses)', formatINR(fin.cashOutPaise)],
    ['Net cash flow', formatINR(fin.netCashFlowPaise)],
    ['Physical silver in', formatGrams(fin.physicalSilverInMg)],
    ['Physical silver out', formatGrams(fin.physicalSilverOutMg)],
    ['Net fine silver movement', formatGrams(fin.netFineMovementMg)],
    ['Incoming rate cuts', formatGrams(fin.rateCutsInMg)],
    ['Outgoing rate cuts', formatGrams(fin.rateCutsOutMg)],
  ];

  const sales = fin.scopedTransactions.filter((t) => t.type === 'jewellery_sale');
  const purchases = fin.scopedTransactions.filter((t) => t.type === 'jewellery_purchase');
  const payments = fin.scopedTransactions.filter((t) => !['jewellery_sale', 'jewellery_purchase', 'expense'].includes(t.type));
  const expenses = fin.scopedTransactions.filter((t) => t.type === 'expense');

  const exportPdf = async () => {
    setPdfBusy(true);
    try {
      const sub = `${locationScope} · ${formatBusinessDate(fromDate)} to ${formatBusinessDate(toDate)}`;
      if (tab === 'Summary') {
        await downloadTablePDF({
          filename: `Financial-summary-${fromDate}-to-${toDate}.pdf`,
          title: 'Financial reports · Summary',
          subtitle: sub,
          company,
          columns: [
            { header: 'Account', widthRatio: 2.2 },
            { header: 'Total for period', align: 'right', widthRatio: 1.4 },
          ],
          rows: summaryRows,
        });
      } else if (tab === 'Remaining stock') {
        await downloadTablePDF({
          filename: `Financial-stock-${toDate}.pdf`,
          title: 'Financial reports · Remaining stock',
          subtitle: `${locationScope} · Closing snapshot as of ${formatBusinessDate(toDate)}`,
          company,
          columns: [
            { header: 'Item', widthRatio: 1.8 },
            { header: 'Item code', widthRatio: 1.1 },
            { header: 'Category', widthRatio: 1.2 },
            { header: 'Quantity', align: 'right', widthRatio: 0.8 },
            { header: 'Actual silver', align: 'right', widthRatio: 1.1 },
            { header: 'Fine silver', align: 'right', widthRatio: 1.1 },
          ],
          rows: stock.map((r) => [r.itemName, r.itemCode, r.category || '—', String(r.qty), formatGrams(r.actualMg), formatGrams(r.fineMg)]),
        });
      } else if (tab === 'Rate cuts') {
        await downloadTablePDF({
          filename: `Financial-rate-cuts-${fromDate}-to-${toDate}.pdf`,
          title: 'Financial reports · Rate cuts',
          subtitle: sub,
          company,
          columns: [
            { header: 'Date', widthRatio: 1.0 },
            { header: 'Reference', widthRatio: 1.0 },
            { header: 'Party / Reason', widthRatio: 1.5 },
            { header: 'Rate (₹/g)', align: 'right', widthRatio: 1.0 },
            { header: 'Rate cuts in', align: 'right', widthRatio: 1.0 },
            { header: 'Rate cuts paid', align: 'right', widthRatio: 1.0 },
            { header: 'Net pending', align: 'right', widthRatio: 1.0 },
          ],
          rows: rc.rows.map((r) => [
            formatBusinessDate(r.businessDate), r.reference, r.partyOrReason, formatRatePerGram(r.rateScaled),
            toBigInt(r.cutsInMg) > 0n ? formatGrams(r.cutsInMg) : '—',
            toBigInt(r.cutsPaidMg) > 0n ? formatGrams(r.cutsPaidMg) : '—',
            formatGrams(r.netPendingMg),
          ]),
        });
      } else {
        const list = tab === 'Sales' ? sales : tab === 'Purchases' ? purchases : tab === 'Payments' ? payments : expenses;
        await exportTxList(`Financial reports · ${tab}`, sub, `Financial-${tab}-${fromDate}-to-${toDate}.pdf`, company, list);
      }
    } finally {
      setPdfBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="sd-main-heading">Financial reports</h1>
        <div className="flex flex-wrap items-center gap-2.5">
          <DateRangeSelector fromDate={fromDate} toDate={toDate} onChange={(f, t) => { setFromDate(f); setToDate(t); }} />
          <button type="button" onClick={exportPdf} disabled={pdfBusy} className="sd-btn sd-btn-secondary">
            <Download size={16} />
            <span>{pdfBusy ? 'Preparing…' : 'Download PDF'}</span>
          </button>
        </div>
      </div>

      <div className="flex items-center gap-1 border-b border-[#e3e8f0] overflow-x-auto">
        {(['Summary', 'Sales', 'Purchases', 'Payments', 'Expenses', 'Rate cuts', 'Remaining stock'] as const).map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            className={`px-4 py-2.5 text-[14px] font-medium border-b-2 whitespace-nowrap cursor-pointer ${
              tab === t ? 'border-[#245ef5] text-[#215df3]' : 'border-transparent text-[#68758b] hover:text-[#141e35]'
            }`}
          >
            {t}
          </button>
        ))}
      </div>

      <div className="sd-card overflow-hidden">
        {tab === 'Summary' && (
          <div className="sd-table-wrap">
            <table className="sd-table">
              <thead>
                <tr>
                  <th>Account</th>
                  <th style={{ textAlign: 'right' }}>Total for period</th>
                </tr>
              </thead>
              <tbody>
                {summaryRows.map(([k, v]) => (
                  <tr key={k}>
                    <td className="font-medium text-[#141e35]">{k}</td>
                    <td className="text-right sd-tabular font-semibold text-[#141e35]">{v}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {tab === 'Sales' && <TransactionListTable transactions={sales} whatsappStatuses={whatsappStatuses} onView={onViewTransaction} onOpenParty={onOpenParty} />}
        {tab === 'Purchases' && <TransactionListTable transactions={purchases} whatsappStatuses={whatsappStatuses} onView={onViewTransaction} onOpenParty={onOpenParty} />}
        {tab === 'Payments' && <TransactionListTable transactions={payments} whatsappStatuses={whatsappStatuses} onView={onViewTransaction} onOpenParty={onOpenParty} />}
        {tab === 'Expenses' && <TransactionListTable transactions={expenses} whatsappStatuses={whatsappStatuses} onView={onViewTransaction} onOpenParty={onOpenParty} />}
        {tab === 'Rate cuts' && (
          <div className="sd-table-wrap">
            {rc.rows.length === 0 ? (
              <div className="py-12 text-center text-[14px] text-[#68758b]">No rate cuts in this period.</div>
            ) : (
              <table className="sd-table">
                <thead>
                  <tr>
                    <th>Date</th><th>Reference</th><th>Party / Reason</th>
                    <th style={{ textAlign: 'right' }}>Rate (₹/g)</th>
                    <th style={{ textAlign: 'right' }}>Rate cuts in</th>
                    <th style={{ textAlign: 'right' }}>Rate cuts paid</th>
                    <th style={{ textAlign: 'right' }}>Net pending</th>
                  </tr>
                </thead>
                <tbody>
                  {rc.rows.map((r) => (
                    <tr key={r.txId}>
                      <td className="sd-tabular">{formatBusinessDate(r.businessDate)}</td>
                      <td className="font-semibold text-[#141e35] sd-tabular">{r.reference}</td>
                      <td>{r.partyOrReason}</td>
                      <td className="text-right sd-tabular">{formatRatePerGram(r.rateScaled)}</td>
                      <td className="text-right sd-tabular">{toBigInt(r.cutsInMg) > 0n ? formatGrams(r.cutsInMg) : '—'}</td>
                      <td className="text-right sd-tabular">{toBigInt(r.cutsPaidMg) > 0n ? formatGrams(r.cutsPaidMg) : '—'}</td>
                      <td className="text-right sd-tabular font-semibold text-[#141e35]">{formatGrams(r.netPendingMg)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
        {tab === 'Remaining stock' && (
          <div className="sd-table-wrap">
            {stock.length === 0 ? (
              <div className="py-12 text-center text-[14px] text-[#68758b]">No stock snapshot items.</div>
            ) : (
              <table className="sd-table">
                <thead>
                  <tr>
                    <th>Item</th><th>Item code</th><th>Category</th>
                    <th style={{ textAlign: 'right' }}>Quantity</th>
                    <th style={{ textAlign: 'right' }}>Actual silver</th>
                    <th style={{ textAlign: 'right' }}>Fine silver</th>
                  </tr>
                </thead>
                <tbody>
                  {stock.map((s) => (
                    <tr key={s.itemId}>
                      <td className="font-semibold text-[#141e35]">{s.itemName}</td>
                      <td className="sd-tabular">{s.itemCode}</td>
                      <td>{s.category || '—'}</td>
                      <td className="text-right sd-tabular">{s.qty}</td>
                      <td className="text-right sd-tabular">{formatGrams(s.actualMg)}</td>
                      <td className="text-right sd-tabular font-semibold text-[#141e35]">{formatGrams(s.fineMg)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export function RateCutReportPage({
  transactions,
  company,
  locationScope,
  onViewTransaction,
}: {
  transactions: TransactionRecord[];
  company: CompanyProfile;
  locationScope: LocationScope;
  onViewTransaction: (tx: TransactionRecord) => void;
}) {
  const today = getTodayIST();
  const [fromDate, setFromDate] = useState(getMonthStartIST(today));
  const [toDate, setToDate] = useState(today);
  const [search, setSearch] = useState('');
  const [pdfBusy, setPdfBusy] = useState(false);

  const rc = useMemo(() => computeRateCutReport(transactions, { fromDate, toDate, locationScope }), [transactions, fromDate, toDate, locationScope]);

  const displayed = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return rc.rows;
    return rc.rows.filter((r) => r.reference.toLowerCase().includes(q) || r.partyOrReason.toLowerCase().includes(q));
  }, [rc.rows, search]);

  const exportPdf = async () => {
    setPdfBusy(true);
    try {
      await downloadTablePDF({
        filename: `Rate-cut-report-${fromDate}-to-${toDate}.pdf`,
        title: 'Rate cut report',
        subtitle: `${locationScope} · ${formatBusinessDate(fromDate)} to ${formatBusinessDate(toDate)}`,
        company,
        summaryCards: [
          { label: rc.openingPendingMg < 0n ? 'Opening excess' : 'Opening pending', value: formatGrams(rc.openingPendingMg < 0n ? -rc.openingPendingMg : rc.openingPendingMg) },
          { label: 'Rate cuts in', value: formatGrams(rc.cutsInMg) },
          { label: 'Rate cuts paid', value: formatGrams(rc.cutsPaidMg) },
          { label: rc.closingPendingMg < 0n ? 'Excess cut' : 'Pending rate cut', value: formatGrams(rc.closingPendingMg < 0n ? -rc.closingPendingMg : rc.closingPendingMg) },
        ],
        columns: [
          { header: 'Date', widthRatio: 1.0 },
          { header: 'Reference', widthRatio: 1.0 },
          { header: 'Party / Reason', widthRatio: 1.5 },
          { header: 'Rate (₹/g)', align: 'right', widthRatio: 1.0 },
          { header: 'Rate cuts in', align: 'right', widthRatio: 1.0 },
          { header: 'Rate cuts paid', align: 'right', widthRatio: 1.0 },
          { header: 'Net pending', align: 'right', widthRatio: 1.0 },
        ],
        rows: displayed.map((r) => [
          formatBusinessDate(r.businessDate), r.reference, r.partyOrReason, formatRatePerGram(r.rateScaled),
          toBigInt(r.cutsInMg) > 0n ? formatGrams(r.cutsInMg) : '—',
          toBigInt(r.cutsPaidMg) > 0n ? formatGrams(r.cutsPaidMg) : '—',
          formatGrams(r.netPendingMg),
        ]),
      });
    } finally {
      setPdfBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="sd-main-heading">Rate cut report</h1>
        <div className="flex flex-wrap items-center gap-2.5">
          <DateRangeSelector fromDate={fromDate} toDate={toDate} onChange={(f, t) => { setFromDate(f); setToDate(t); }} />
          <button type="button" onClick={exportPdf} disabled={pdfBusy} className="sd-btn sd-btn-secondary">
            <Download size={16} />
            <span>{pdfBusy ? 'Preparing…' : 'Download PDF'}</span>
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-[var(--sd-gap)]">
        <div className="sd-card p-5">
          <div className="text-[13px] text-[#68758b]">{rc.openingPendingMg < 0n ? 'Opening excess' : 'Opening pending'}</div>
          <div className="text-[20px] font-bold text-[#141e35] sd-tabular mt-1">{formatGrams(rc.openingPendingMg < 0n ? -rc.openingPendingMg : rc.openingPendingMg)}</div>
        </div>
        <div className="sd-card p-5">
          <div className="text-[13px] text-[#68758b]">Rate cuts in</div>
          <div className="text-[20px] font-bold text-[#141e35] sd-tabular mt-1">{formatGrams(rc.cutsInMg)}</div>
        </div>
        <div className="sd-card p-5">
          <div className="text-[13px] text-[#68758b]">Rate cuts paid</div>
          <div className="text-[20px] font-bold text-[#141e35] sd-tabular mt-1">{formatGrams(rc.cutsPaidMg)}</div>
        </div>
        <div className="sd-card p-5">
          <div className="text-[13px] text-[#68758b]">{rc.closingPendingMg < 0n ? 'Excess cut' : 'Pending rate cut'}</div>
          <div className="text-[20px] font-bold text-[#141e35] sd-tabular mt-1">{formatGrams(rc.closingPendingMg < 0n ? -rc.closingPendingMg : rc.closingPendingMg)}</div>
        </div>
      </div>

      <div className="relative w-full sm:w-[300px]">
        <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#68758b]" />
        <input className="sd-input pl-9" placeholder="Search entries…" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>

      <div className="sd-card overflow-hidden">
        {displayed.length === 0 ? (
          <div className="py-14 text-center text-[14px] text-[#68758b]">No genuine rate cuts in this range.</div>
        ) : (
          <div className="sd-table-wrap">
            <table className="sd-table">
              <thead>
                <tr>
                  <th>Date</th><th>Reference</th><th>Party / Reason</th>
                  <th style={{ textAlign: 'right' }}>Rate (₹/g)</th>
                  <th style={{ textAlign: 'right' }}>Rate cuts in</th>
                  <th style={{ textAlign: 'right' }}>Rate cuts paid</th>
                  <th style={{ textAlign: 'right' }}>Net pending</th>
                </tr>
              </thead>
              <tbody>
                {displayed.map((r) => {
                  const tx = transactions.find((t) => t.id === r.txId);
                  return (
                    <tr key={r.txId} className="sd-row-click" onClick={() => tx && onViewTransaction(tx)}>
                      <td className="sd-tabular whitespace-nowrap text-[#68758b]">{formatBusinessDate(r.businessDate)}</td>
                      <td className="font-semibold text-[#141e35] sd-tabular whitespace-nowrap">{r.reference}</td>
                      <td>{r.partyOrReason}</td>
                      <td className="text-right sd-tabular">{formatRatePerGram(r.rateScaled)}</td>
                      <td className="text-right sd-tabular">{toBigInt(r.cutsInMg) > 0n ? formatGrams(r.cutsInMg) : '—'}</td>
                      <td className="text-right sd-tabular">{toBigInt(r.cutsPaidMg) > 0n ? formatGrams(r.cutsPaidMg) : '—'}</td>
                      <td className="text-right sd-tabular font-semibold text-[#141e35]">{formatGrams(r.netPendingMg)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

export function AllTransactionsPage({
  transactions,
  company,
  locationScope,
  whatsappStatuses,
  onViewTransaction,
  onOpenParty,
}: {
  transactions: TransactionRecord[];
  company: CompanyProfile;
  locationScope: LocationScope;
  whatsappStatuses?: Record<string, InvoiceWhatsAppStatusSummary>;
  onViewTransaction: (tx: TransactionRecord) => void;
  onOpenParty: (partyId: string) => void;
}) {
  const [throughDate, setThroughDate] = useState(getTodayIST());
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState('All types');
  const [pdfBusy, setPdfBusy] = useState(false);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sortTransactionsNewestFirst(
      transactions.filter((t) => {
        if (t.businessDate > throughDate) return false;
        if (locationScope !== 'All locations' && t.location !== locationScope) return false;
        if (typeFilter !== 'All types' && t.type !== typeFilter) return false;
        if (!q) return true;
        const party = t.partySnapshot?.name?.toLowerCase() || '';
        const rem = (t.remarks || t.reasonForExpense || '').toLowerCase();
        const mode = (t.paymentMode || '').toLowerCase();
        const itemHit = t.lines.some((l) => l.itemCode.toLowerCase().includes(q) || l.itemName.toLowerCase().includes(q));
        return (
          t.reference.toLowerCase().includes(q) ||
          party.includes(q) ||
          rem.includes(q) ||
          mode.includes(q) ||
          t.location.toLowerCase().includes(q) ||
          itemHit
        );
      })
    );
  }, [transactions, throughDate, locationScope, typeFilter, search]);

  const metrics = useMemo(() => {
    let grossFineMag = 0n;
    let invoiceVal = 0n;
    let cashIn = 0n;
    let cashOut = 0n;
    for (const t of filtered) {
      const f = toBigInt(t.fineMg) > 0n ? toBigInt(t.fineMg) : toBigInt(t.rateCutWeightMg);
      grossFineMag += f < 0n ? -f : f;
      if (t.type === 'jewellery_sale' || t.type === 'jewellery_purchase') {
        invoiceVal += toBigInt(t.totalAmountPaise);
      }
      if (!t.isReversal) {
        cashIn += toBigInt(t.cashInPaise);
        cashOut += toBigInt(t.cashOutPaise);
      } else {
        cashIn += toBigInt(t.cashOutPaise);
        cashOut += toBigInt(t.cashInPaise);
      }
    }
    return { count: filtered.length, grossFineMag, invoiceVal, netCash: cashIn - cashOut };
  }, [filtered]);

  const exportPdf = async () => {
    setPdfBusy(true);
    try {
      await exportTxList(
        'All transactions',
        `${locationScope} · Through ${formatBusinessDate(throughDate)} · ${typeFilter}`,
        `All-transactions-${throughDate}.pdf`,
        company,
        filtered
      );
    } finally {
      setPdfBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="sd-main-heading">All transactions</h1>
        <div className="flex flex-wrap items-center gap-2.5">
          <DateSelector value={throughDate} onChange={setThroughDate} />
          <button type="button" onClick={exportPdf} disabled={pdfBusy} className="sd-btn sd-btn-secondary">
            <Download size={16} />
            <span>{pdfBusy ? 'Preparing…' : 'Download PDF'}</span>
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-[var(--sd-gap)]">
        <div className="sd-card p-5">
          <div className="text-[13px] text-[#68758b]">Transactions</div>
          <div className="text-[20px] font-bold text-[#141e35] sd-tabular mt-1">{metrics.count}</div>
        </div>
        <div className="sd-card p-5">
          <div className="text-[13px] text-[#68758b]">Fine silver (gross)</div>
          <div className="text-[20px] font-bold text-[#141e35] sd-tabular mt-1">{formatGrams(metrics.grossFineMag)}</div>
        </div>
        <div className="sd-card p-5">
          <div className="text-[13px] text-[#68758b]">Invoice value</div>
          <div className="text-[20px] font-bold text-[#141e35] sd-tabular mt-1">{formatINR(metrics.invoiceVal)}</div>
        </div>
        <div className="sd-card p-5">
          <div className="text-[13px] text-[#68758b]">Net cash flow</div>
          <div className="text-[20px] font-bold text-[#141e35] sd-tabular mt-1">{formatINR(metrics.netCash)}</div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5 w-full sm:w-auto">
          <div className="relative w-full sm:w-[290px]">
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#68758b]" />
            <input className="sd-input pl-9" placeholder="Search customer, item, reference, mode…" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <select className="sd-input !w-auto min-w-[180px]" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
            <option value="All types">All types</option>
            {(Object.entries(TRANSACTION_META) as [TransactionType, { meaning: string }][]).map(([k, v]) => (
              <option key={k} value={k}>{v.meaning}</option>
            ))}
          </select>
        </div>
        <div className="text-[13px] text-[#68758b] sd-tabular">{filtered.length} {filtered.length === 1 ? 'record' : 'records'}</div>
      </div>

      <div className="sd-card overflow-hidden">
        <TransactionListTable transactions={filtered} whatsappStatuses={whatsappStatuses} onView={onViewTransaction} onOpenParty={onOpenParty} />
      </div>
    </div>
  );
}

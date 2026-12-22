import { useMemo, useState } from 'react';
import { Download, Search } from 'lucide-react';
import { computeCashRegister, computeSilverRegister } from '../../shared/accounting.ts';
import { PAYMENT_MODES } from '../../shared/constants.ts';
import { formatBusinessDate, formatGrams, formatINR, getTodayIST, toBigInt } from '../../shared/exact.ts';
import type { CompanyProfile, LocationScope, TransactionRecord } from '../../shared/types.ts';
import { DateSelector } from '../components/DateControls.tsx';
import { downloadTablePDF } from '../lib/pdf.ts';

export function SilverRegisterPage({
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
  const [asOfDate, setAsOfDate] = useState(getTodayIST());
  const [search, setSearch] = useState('');
  const [pdfBusy, setPdfBusy] = useState(false);

  const reg = useMemo(
    () => computeSilverRegister(transactions, { asOfDate, locationScope, fromDate: '0001-01-01' }),
    [transactions, asOfDate, locationScope]
  );

  const displayed = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return reg.rows;
    return reg.rows.filter(
      (r) =>
        r.reference.toLowerCase().includes(q) ||
        r.partyOrReason.toLowerCase().includes(q) ||
        r.movementLabel.toLowerCase().includes(q)
    );
  }, [reg.rows, search]);

  const hiddenBySearch = search.trim() !== '' && displayed.length !== reg.rows.length;

  const exportPdf = async () => {
    setPdfBusy(true);
    try {
      await downloadTablePDF({
        filename: `Silver-register-${asOfDate}.pdf`,
        title: 'Silver register',
        subtitle: `${locationScope} · Through ${formatBusinessDate(asOfDate)}`,
        company,
        summaryCards: [
          { label: 'Opening balance', value: formatGrams(reg.openingMg) },
          { label: 'Silver in', value: formatGrams(reg.inMg) },
          { label: 'Silver out', value: formatGrams(reg.outMg) },
          { label: 'Closing balance', value: formatGrams(reg.closingMg) },
        ],
        columns: [
          { header: 'Date', widthRatio: 0.95 },
          { header: 'Reference', widthRatio: 0.95 },
          { header: 'Party / Reason', widthRatio: 1.5 },
          { header: 'Movement', widthRatio: 1.3 },
          { header: 'Silver in', align: 'right', widthRatio: 0.95 },
          { header: 'Silver out', align: 'right', widthRatio: 0.95 },
          { header: 'Balance', align: 'right', widthRatio: 1.0 },
        ],
        rows: displayed.map((r) => [
          formatBusinessDate(r.businessDate),
          r.reference,
          r.partyOrReason,
          r.movementLabel,
          toBigInt(r.inVal) > 0n ? formatGrams(r.inVal) : '—',
          toBigInt(r.outVal) > 0n ? formatGrams(r.outVal) : '—',
          formatGrams(r.runningBalance),
        ]),
        note: hiddenBySearch ? 'Totals include lines hidden by text search.' : 'Physical fine grams only. Cash rate cuts have zero physical effect.',
      });
    } finally {
      setPdfBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="sd-main-heading">Silver register</h1>
        <div className="flex flex-wrap items-center gap-2.5">
          <DateSelector value={asOfDate} onChange={setAsOfDate} />
          <button type="button" onClick={exportPdf} disabled={pdfBusy} className="sd-btn sd-btn-secondary">
            <Download size={16} />
            <span>{pdfBusy ? 'Preparing…' : 'Download PDF'}</span>
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-[var(--sd-gap)]">
        {[
          { label: 'Opening balance', value: formatGrams(reg.openingMg) },
          { label: 'Silver in', value: formatGrams(reg.inMg) },
          { label: 'Silver out', value: formatGrams(reg.outMg) },
          { label: 'Closing balance', value: formatGrams(reg.closingMg) },
        ].map((c) => (
          <div key={c.label} className="sd-card p-5">
            <div className="text-[13px] text-[#68758b]">{c.label}</div>
            <div className="text-[20px] font-bold text-[#141e35] sd-tabular mt-1">{c.value}</div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative w-full sm:w-[300px]">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#68758b]" />
          <input className="sd-input pl-9" placeholder="Search reference, party, movement…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <div className="text-[13px] text-[#68758b] sd-tabular">
          {displayed.length} {displayed.length === 1 ? 'entry' : 'entries'}
          {hiddenBySearch && <span className="ml-2 text-[#b45309]">(Totals include hidden rows)</span>}
        </div>
      </div>

      <div className="sd-card overflow-hidden">
        {displayed.length === 0 ? (
          <div className="py-14 text-center text-[14px] text-[#68758b]">No physical silver movements recorded.</div>
        ) : (
          <div className="sd-table-wrap">
            <table className="sd-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Reference</th>
                  <th>Party / Reason</th>
                  <th>Movement</th>
                  <th style={{ textAlign: 'right' }}>Silver in</th>
                  <th style={{ textAlign: 'right' }}>Silver out</th>
                  <th style={{ textAlign: 'right' }}>Balance</th>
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
                      <td>{r.movementLabel}</td>
                      <td className="text-right sd-tabular text-[#00754f] font-medium">{toBigInt(r.inVal) > 0n ? formatGrams(r.inVal) : '—'}</td>
                      <td className="text-right sd-tabular text-[#be243b] font-medium">{toBigInt(r.outVal) > 0n ? formatGrams(r.outVal) : '—'}</td>
                      <td className="text-right sd-tabular font-semibold text-[#141e35]">{formatGrams(r.runningBalance)}</td>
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

export function CashRegisterPage({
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
  const [asOfDate, setAsOfDate] = useState(getTodayIST());
  const [paymentMode, setPaymentMode] = useState('All payment modes');
  const [search, setSearch] = useState('');
  const [pdfBusy, setPdfBusy] = useState(false);

  const reg = useMemo(
    () => computeCashRegister(transactions, { asOfDate, locationScope, fromDate: '0001-01-01', paymentMode }),
    [transactions, asOfDate, locationScope, paymentMode]
  );

  const displayed = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return reg.rows;
    return reg.rows.filter(
      (r) =>
        r.reference.toLowerCase().includes(q) ||
        r.partyOrReason.toLowerCase().includes(q) ||
        r.movementLabel.toLowerCase().includes(q)
    );
  }, [reg.rows, search]);

  const hiddenBySearch = search.trim() !== '' && displayed.length !== reg.rows.length;

  const exportPdf = async () => {
    setPdfBusy(true);
    try {
      await downloadTablePDF({
        filename: `Cash-register-${asOfDate}.pdf`,
        title: 'Cash register',
        subtitle: `${locationScope} · ${paymentMode} · Through ${formatBusinessDate(asOfDate)}`,
        company,
        summaryCards: [
          { label: 'Opening balance', value: formatINR(reg.openingPaise) },
          { label: 'Cash in', value: formatINR(reg.inPaise) },
          { label: 'Cash out', value: formatINR(reg.outPaise) },
          { label: 'Closing balance', value: formatINR(reg.closingPaise) },
        ],
        columns: [
          { header: 'Date', widthRatio: 0.95 },
          { header: 'Reference', widthRatio: 0.95 },
          { header: 'Party / Reason', widthRatio: 1.5 },
          { header: 'Mode', widthRatio: 0.9 },
          { header: 'Cash in', align: 'right', widthRatio: 1.0 },
          { header: 'Cash out', align: 'right', widthRatio: 1.0 },
          { header: 'Balance', align: 'right', widthRatio: 1.05 },
        ],
        rows: displayed.map((r) => [
          formatBusinessDate(r.businessDate),
          r.reference,
          r.partyOrReason,
          r.paymentMode || '—',
          toBigInt(r.inVal) > 0n ? formatINR(r.inVal) : '—',
          toBigInt(r.outVal) > 0n ? formatINR(r.outVal) : '—',
          formatINR(r.runningBalance),
        ]),
        note: hiddenBySearch ? 'Totals include lines hidden by text search.' : undefined,
      });
    } finally {
      setPdfBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="sd-main-heading">Cash register</h1>
        <div className="flex flex-wrap items-center gap-2.5">
          <DateSelector value={asOfDate} onChange={setAsOfDate} />
          <button type="button" onClick={exportPdf} disabled={pdfBusy} className="sd-btn sd-btn-secondary">
            <Download size={16} />
            <span>{pdfBusy ? 'Preparing…' : 'Download PDF'}</span>
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-[var(--sd-gap)]">
        {[
          { label: 'Opening balance', value: formatINR(reg.openingPaise) },
          { label: 'Cash in', value: formatINR(reg.inPaise) },
          { label: 'Cash out', value: formatINR(reg.outPaise) },
          { label: 'Closing balance', value: formatINR(reg.closingPaise) },
        ].map((c) => (
          <div key={c.label} className="sd-card p-5">
            <div className="text-[13px] text-[#68758b]">{c.label}</div>
            <div className="text-[20px] font-bold text-[#141e35] sd-tabular mt-1">{c.value}</div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5 w-full sm:w-auto">
          <div className="relative w-full sm:w-[270px]">
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#68758b]" />
            <input className="sd-input pl-9" placeholder="Search reference, party, reason…" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <select className="sd-input !w-auto min-w-[165px]" value={paymentMode} onChange={(e) => setPaymentMode(e.target.value)}>
            <option value="All payment modes">All payment modes</option>
            {PAYMENT_MODES.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        </div>
        <div className="text-[13px] text-[#68758b] sd-tabular">
          {displayed.length} {displayed.length === 1 ? 'entry' : 'entries'}
          {hiddenBySearch && <span className="ml-2 text-[#b45309]">(Totals include hidden rows)</span>}
        </div>
      </div>

      <div className="sd-card overflow-hidden">
        {displayed.length === 0 ? (
          <div className="py-14 text-center text-[14px] text-[#68758b]">No cash movements recorded.</div>
        ) : (
          <div className="sd-table-wrap">
            <table className="sd-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Reference</th>
                  <th>Party / Reason</th>
                  <th>Mode</th>
                  <th style={{ textAlign: 'right' }}>Cash in</th>
                  <th style={{ textAlign: 'right' }}>Cash out</th>
                  <th style={{ textAlign: 'right' }}>Balance</th>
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
                      <td>{r.paymentMode || '—'}</td>
                      <td className="text-right sd-tabular text-[#00754f] font-medium">{toBigInt(r.inVal) > 0n ? formatINR(r.inVal) : '—'}</td>
                      <td className="text-right sd-tabular text-[#be243b] font-medium">{toBigInt(r.outVal) > 0n ? formatINR(r.outVal) : '—'}</td>
                      <td className="text-right sd-tabular font-semibold text-[#141e35]">{formatINR(r.runningBalance)}</td>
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

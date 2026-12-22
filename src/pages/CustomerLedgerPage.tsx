import { useMemo, useState } from 'react';
import { ArrowLeft, BanknoteArrowDown, Download, Search } from 'lucide-react';
import { computePartyBalance, computePartyLedgerEntries, getBucketStatus } from '../../shared/accounting.ts';
import { TRANSACTION_META } from '../../shared/constants.ts';
import { formatBusinessDate, formatGrams, formatINR, getTodayIST, toBigInt } from '../../shared/exact.ts';
import type { CompanyProfile, Customer, LocationScope, PartyBalanceBreakdown, TransactionRecord } from '../../shared/types.ts';
import { DateSelector } from '../components/DateControls.tsx';
import { downloadTablePDF } from '../lib/pdf.ts';

type BalanceFilter = 'All balances' | 'To collect' | 'Advance paid' | 'Advance received' | 'To pay';

const STATUS_BADGE: Record<ReturnType<typeof getBucketStatus>, { label: string; bg: string; text: string }> = {
  to_collect: { label: 'To collect', bg: '#fff0f2', text: '#be243b' },
  advance_paid: { label: 'Advance paid', bg: '#e4f8ee', text: '#00754f' },
  advance_received: { label: 'Advance received', bg: '#eef2fc', text: '#475a99' },
  to_pay: { label: 'To pay', bg: '#eff3f8', text: '#475569' },
  settled: { label: 'Settled', bg: '#f4f6fa', text: '#68758b' },
};

function BucketChip({ val, advRec, advPaid, formatted }: { val: bigint; advRec: bigint; advPaid: bigint; formatted: string }) {
  const status = getBucketStatus(val, advRec, advPaid);
  if (status === 'settled') return <span className="text-[#68758b] sd-tabular">{formatted}</span>;
  const st = STATUS_BADGE[status];
  return (
    <div className="inline-flex flex-col items-end gap-0.5">
      <span className="font-semibold sd-tabular" style={{ color: st.text }}>{formatted}</span>
      <span className="text-[10.5px] font-semibold px-1.5 py-0.5 rounded-[5px] whitespace-nowrap" style={{ background: st.bg, color: st.text }}>
        {st.label}
      </span>
    </div>
  );
}

export function CustomerLedgerPage({
  customers,
  transactions,
  company,
  locationScope,
  selectedPartyId,
  onSelectParty,
  onReceivePayment,
  onViewTransaction,
}: {
  customers: Customer[];
  transactions: TransactionRecord[];
  company: CompanyProfile;
  locationScope: LocationScope;
  selectedPartyId: string | null;
  onSelectParty: (id: string | null) => void;
  onReceivePayment: (partyId: string) => void;
  onViewTransaction: (tx: TransactionRecord) => void;
}) {
  const [asOfDate, setAsOfDate] = useState(getTodayIST());
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<BalanceFilter>('All balances');
  const [pdfBusy, setPdfBusy] = useState(false);

  const balances = useMemo(() => {
    const map = new Map<string, PartyBalanceBreakdown>();
    for (const c of customers) {
      map.set(c.id, computePartyBalance(transactions, c.id, { asOfDate, locationScope }));
    }
    return map;
  }, [customers, transactions, asOfDate, locationScope]);

  // Summary cards: To collect & Advance paid
  const summary = useMemo(() => {
    let toCollectRs = 0n;
    let toCollectFine = 0n;
    let advPaidRs = 0n;
    let advPaidFine = 0n;

    for (const b of balances.values()) {
      const f = toBigInt(b.fineMg);
      const fs = getBucketStatus(f, toBigInt(b.advanceReceivedFineMg), toBigInt(b.advancePaidFineMg));
      if (fs === 'to_collect') toCollectFine += f;
      if (fs === 'advance_paid') advPaidFine += f;

      const buckets: [bigint, bigint, bigint][] = [
        [toBigInt(b.silverAmountPaise), toBigInt(b.advanceReceivedSilverPaise), toBigInt(b.advancePaidSilverPaise)],
        [toBigInt(b.makingPaise), toBigInt(b.advanceReceivedMakingPaise), toBigInt(b.advancePaidMakingPaise)],
        [toBigInt(b.piecePaise), toBigInt(b.advanceReceivedPiecePaise), toBigInt(b.advancePaidPiecePaise)],
      ];
      for (const [v, ar, ap] of buckets) {
        const s = getBucketStatus(v, ar, ap);
        if (s === 'to_collect') toCollectRs += v;
        if (s === 'advance_paid') advPaidRs += v;
      }
    }
    return { toCollectRs, toCollectFine, advPaidRs, advPaidFine };
  }, [balances]);

  const anyFixedPriceSilver = useMemo(
    () => Array.from(balances.values()).some((b) => toBigInt(b.silverAmountPaise) !== 0n),
    [balances]
  );

  // Main Customer ledger list (must stay above any early return per React Rules of Hooks)
  const filteredCustomers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return customers.filter((c) => {
      if (q && !(c.name.toLowerCase().includes(q) || c.code.toLowerCase().includes(q) || c.mobile.includes(q))) {
        return false;
      }
      if (filter === 'All balances') return true;
      const b = balances.get(c.id);
      if (!b) return false;
      const statuses = [
        getBucketStatus(toBigInt(b.fineMg), toBigInt(b.advanceReceivedFineMg), toBigInt(b.advancePaidFineMg)),
        getBucketStatus(toBigInt(b.silverAmountPaise), toBigInt(b.advanceReceivedSilverPaise), toBigInt(b.advancePaidSilverPaise)),
        getBucketStatus(toBigInt(b.makingPaise), toBigInt(b.advanceReceivedMakingPaise), toBigInt(b.advancePaidMakingPaise)),
        getBucketStatus(toBigInt(b.piecePaise), toBigInt(b.advanceReceivedPiecePaise), toBigInt(b.advancePaidPiecePaise)),
      ];
      if (filter === 'To collect') return statuses.includes('to_collect');
      if (filter === 'Advance paid') return statuses.includes('advance_paid');
      if (filter === 'Advance received') return statuses.includes('advance_received');
      if (filter === 'To pay') return statuses.includes('to_pay');
      return true;
    });
  }, [customers, balances, search, filter]);

  // Party detail view
  if (selectedPartyId) {
    const party = customers.find((c) => c.id === selectedPartyId);
    const bal = party ? balances.get(party.id) : null;
    const entries = party
      ? computePartyLedgerEntries(transactions, party.id, { asOfDate, locationScope })
      : [];

    const exportPartyPdf = async () => {
      if (!party || !bal) return;
      setPdfBusy(true);
      try {
        await downloadTablePDF({
          filename: `Ledger-${party.code}-${asOfDate}.pdf`,
          title: `Customer ledger · ${party.name}`,
          subtitle: `${party.code}${party.city ? ` · ${party.city}` : ''} · ${locationScope} · As of ${formatBusinessDate(asOfDate)}`,
          company,
          summaryCards: [
            { label: 'Fine silver', value: formatGrams(bal.fineMg) },
            { label: 'Silver amount', value: formatINR(bal.silverAmountPaise) },
            { label: 'Making charges', value: formatINR(bal.makingPaise) },
            { label: 'Per piece', value: formatINR(bal.piecePaise) },
          ],
          columns: [
            { header: 'Date', widthRatio: 1.0 },
            { header: 'Reference', widthRatio: 1.0 },
            { header: 'Type', widthRatio: 1.4 },
            { header: 'Silver change', align: 'right', widthRatio: 1.1 },
            { header: 'Making change', align: 'right', widthRatio: 1.0 },
            { header: 'Piece change', align: 'right', widthRatio: 1.0 },
          ],
          rows: entries.map((e) => [
            formatBusinessDate(e.businessDate),
            e.reference,
            TRANSACTION_META[e.type].meaning,
            toBigInt(e.fineChangeMg) !== 0n ? formatGrams(e.fineChangeMg, { showPlus: true }) : '—',
            toBigInt(e.makingChangePaise) !== 0n ? formatINR(e.makingChangePaise, { showPlus: true }) : '—',
            toBigInt(e.pieceChangePaise) !== 0n ? formatINR(e.pieceChangePaise, { showPlus: true }) : '—',
          ]),
        });
      } finally {
        setPdfBusy(false);
      }
    };

    return (
      <div className="space-y-5">
        <button
          type="button"
          onClick={() => onSelectParty(null)}
          className="inline-flex items-center gap-1.5 text-[13.5px] font-medium text-[#245ef5] hover:underline cursor-pointer"
        >
          <ArrowLeft size={15} /> All customer ledgers
        </button>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="sd-main-heading">{party?.name || 'Customer'}</h1>
            <p className="text-[13.5px] text-[#68758b] mt-0.5">
              {[party?.code, party?.city, party?.mobile].filter(Boolean).join(' · ')}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <DateSelector value={asOfDate} onChange={setAsOfDate} />
            <button type="button" onClick={exportPartyPdf} disabled={pdfBusy} className="sd-btn sd-btn-secondary">
              <Download size={16} />
              <span>{pdfBusy ? 'Preparing…' : 'Download PDF'}</span>
            </button>
            {party && (
              <button type="button" onClick={() => onReceivePayment(party.id)} className="sd-btn sd-btn-primary">
                <BanknoteArrowDown size={16} />
                <span>Receive payment</span>
              </button>
            )}
          </div>
        </div>

        {bal && (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-[var(--sd-gap)]">
            {[
              { label: 'Fine silver', val: toBigInt(bal.fineMg), ar: toBigInt(bal.advanceReceivedFineMg), ap: toBigInt(bal.advancePaidFineMg), fmt: formatGrams(bal.fineMg) },
              { label: 'Silver amount', val: toBigInt(bal.silverAmountPaise), ar: toBigInt(bal.advanceReceivedSilverPaise), ap: toBigInt(bal.advancePaidSilverPaise), fmt: formatINR(bal.silverAmountPaise) },
              { label: 'Making charges', val: toBigInt(bal.makingPaise), ar: toBigInt(bal.advanceReceivedMakingPaise), ap: toBigInt(bal.advancePaidMakingPaise), fmt: formatINR(bal.makingPaise) },
              { label: 'Per piece', val: toBigInt(bal.piecePaise), ar: toBigInt(bal.advanceReceivedPiecePaise), ap: toBigInt(bal.advancePaidPiecePaise), fmt: formatINR(bal.piecePaise) },
            ].map((card) => {
              const st = STATUS_BADGE[getBucketStatus(card.val, card.ar, card.ap)];
              return (
                <div key={card.label} className="sd-card p-5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] text-[#68758b]">{card.label}</span>
                    <span className="text-[10.5px] font-semibold px-1.5 py-0.5 rounded-[5px]" style={{ background: st.bg, color: st.text }}>
                      {st.label}
                    </span>
                  </div>
                  <div className="text-[20px] font-bold sd-tabular mt-1.5" style={{ color: st.text === '#68758b' ? '#141e35' : st.text }}>
                    {card.fmt}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <div className="sd-card overflow-hidden">
          {entries.length === 0 ? (
            <div className="py-12 text-center text-[14px] text-[#68758b]">No ledger entries for this party yet.</div>
          ) : (
            <div className="sd-table-wrap">
              <table className="sd-table">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Reference</th>
                    <th>Type</th>
                    <th style={{ textAlign: 'right' }}>Silver change</th>
                    <th style={{ textAlign: 'right' }}>Making change</th>
                    <th style={{ textAlign: 'right' }}>Piece change</th>
                  </tr>
                </thead>
                <tbody>
                  {entries.map((e) => {
                    const txObj = transactions.find((t) => t.id === e.txId);
                    return (
                      <tr key={e.txId} className="sd-row-click" onClick={() => txObj && onViewTransaction(txObj)}>
                        <td className="sd-tabular whitespace-nowrap text-[#68758b]">{formatBusinessDate(e.businessDate)}</td>
                        <td className="font-semibold text-[#141e35] sd-tabular whitespace-nowrap">{e.reference}</td>
                        <td>
                          {TRANSACTION_META[e.type].meaning}
                          {toBigInt(e.silverAmountChangePaise) !== 0n && (
                            <span className="ml-2 text-[12px] text-[#475a99] sd-tabular">
                              (Priced: {formatINR(e.silverAmountChangePaise, { showPlus: true })})
                            </span>
                          )}
                        </td>
                        <td className="text-right sd-tabular whitespace-nowrap">
                          {toBigInt(e.fineChangeMg) !== 0n ? formatGrams(e.fineChangeMg, { showPlus: true }) : '—'}
                        </td>
                        <td className="text-right sd-tabular whitespace-nowrap">
                          {toBigInt(e.makingChangePaise) !== 0n ? formatINR(e.makingChangePaise, { showPlus: true }) : '—'}
                        </td>
                        <td className="text-right sd-tabular whitespace-nowrap">
                          {toBigInt(e.pieceChangePaise) !== 0n ? formatINR(e.pieceChangePaise, { showPlus: true }) : '—'}
                        </td>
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

  const exportListPdf = async () => {
    setPdfBusy(true);
    try {
      await downloadTablePDF({
        filename: `Customer-ledger-${asOfDate}.pdf`,
        title: 'Customer ledger',
        subtitle: `${locationScope} · As of ${formatBusinessDate(asOfDate)} · ${filter}`,
        company,
        columns: [
          { header: 'Customer / Party', widthRatio: 1.8 },
          { header: 'Customer ID', widthRatio: 0.9 },
          { header: 'Fine silver', align: 'right', widthRatio: 1.1 },
          ...(anyFixedPriceSilver ? [{ header: 'Silver amount', align: 'right' as const, widthRatio: 1.1 }] : []),
          { header: 'Making charges', align: 'right', widthRatio: 1.1 },
          { header: 'Per piece', align: 'right', widthRatio: 1.0 },
          { header: 'Entries', align: 'right', widthRatio: 0.6 },
        ],
        rows: filteredCustomers.map((c) => {
          const b = balances.get(c.id)!;
          return [
            c.name,
            c.code,
            formatGrams(b.fineMg),
            ...(anyFixedPriceSilver ? [formatINR(b.silverAmountPaise)] : []),
            formatINR(b.makingPaise),
            formatINR(b.piecePaise),
            String(b.entriesCount),
          ];
        }),
      });
    } finally {
      setPdfBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="sd-main-heading">Customer ledger</h1>
        <div className="flex flex-wrap items-center gap-2.5">
          <DateSelector value={asOfDate} onChange={setAsOfDate} />
          <button type="button" onClick={exportListPdf} disabled={pdfBusy} className="sd-btn sd-btn-secondary">
            <Download size={16} />
            <span>{pdfBusy ? 'Preparing…' : 'Download PDF'}</span>
          </button>
        </div>
      </div>

      {/* Two clickable summaries */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-[var(--sd-gap)]">
        <button
          type="button"
          onClick={() => setFilter(filter === 'To collect' ? 'All balances' : 'To collect')}
          className={`sd-card p-5 text-left cursor-pointer transition-all ${filter === 'To collect' ? 'ring-2 ring-[#be243b]' : ''}`}
          style={{ borderLeft: '4px solid #be243b' }}
        >
          <div className="text-[13px] font-semibold text-[#be243b]">To collect</div>
          <div className="mt-1.5 flex flex-wrap items-baseline gap-x-5 gap-y-1 sd-tabular">
            <span className="text-[22px] font-bold text-[#be243b]">{formatINR(summary.toCollectRs)}</span>
            <span className="text-[16px] font-semibold text-[#141e35]">{formatGrams(summary.toCollectFine)}</span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => setFilter(filter === 'Advance paid' ? 'All balances' : 'Advance paid')}
          className={`sd-card p-5 text-left cursor-pointer transition-all ${filter === 'Advance paid' ? 'ring-2 ring-[#00754f]' : ''}`}
          style={{ borderLeft: '4px solid #00754f' }}
        >
          <div className="text-[13px] font-semibold text-[#00754f]">Advance paid</div>
          <div className="mt-1.5 flex flex-wrap items-baseline gap-x-5 gap-y-1 sd-tabular">
            <span className="text-[22px] font-bold text-[#00754f]">{formatINR(summary.advPaidRs)}</span>
            <span className="text-[16px] font-semibold text-[#141e35]">{formatGrams(summary.advPaidFine)}</span>
          </div>
        </button>
      </div>

      {/* Search & filter */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative w-full sm:w-[290px]">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#68758b]" />
          <input className="sd-input pl-9" placeholder="Search customer name, ID…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <div className="flex flex-wrap gap-1.5">
          {(['All balances', 'To collect', 'Advance paid', 'Advance received', 'To pay'] as BalanceFilter[]).map((f) => (
            <button
              key={f}
              type="button"
              onClick={() => setFilter(f)}
              className={`h-9 px-3 rounded-lg text-[13px] font-medium cursor-pointer border transition-colors ${
                filter === f
                  ? 'bg-[#eaf1ff] text-[#215df3] border-[#c2d4ff]'
                  : 'bg-white text-[#455269] border-[#e3e8f0] hover:bg-[#f6f8fc]'
              }`}
            >
              {f}
            </button>
          ))}
        </div>
      </div>

      <div className="sd-card overflow-hidden">
        {filteredCustomers.length === 0 ? (
          <div className="py-14 text-center space-y-2.5">
            <div className="text-[14px] text-[#68758b]">No customers match this balance filter.</div>
            {filter !== 'All balances' && (
              <button type="button" onClick={() => setFilter('All balances')} className="sd-btn sd-btn-secondary">
                View all balances
              </button>
            )}
          </div>
        ) : (
          <div className="sd-table-wrap">
            <table className="sd-table">
              <thead>
                <tr>
                  <th>Customer / Party</th>
                  <th>Customer ID</th>
                  <th style={{ textAlign: 'right' }}>Fine silver</th>
                  {anyFixedPriceSilver && <th style={{ textAlign: 'right' }}>Silver amount</th>}
                  <th style={{ textAlign: 'right' }}>Making charges</th>
                  <th style={{ textAlign: 'right' }}>Per piece</th>
                  <th style={{ textAlign: 'right' }}>Entries</th>
                </tr>
              </thead>
              <tbody>
                {filteredCustomers.map((c) => {
                  const b = balances.get(c.id)!;
                  const initials = c.name.split(/\s+/).map((w) => w[0]).join('').toUpperCase().slice(0, 2);
                  return (
                    <tr key={c.id} className="sd-row-click" onClick={() => onSelectParty(c.id)}>
                      <td>
                        <div className="flex items-center gap-2.5">
                          <span className="w-8 h-8 rounded-full bg-[#eef2fc] text-[#215df3] text-[11.5px] font-semibold flex items-center justify-center shrink-0">
                            {initials}
                          </span>
                          <span className="font-semibold text-[#141e35]">{c.name}</span>
                        </div>
                      </td>
                      <td className="sd-tabular">{c.code}</td>
                      <td className="text-right">
                        <BucketChip val={toBigInt(b.fineMg)} advRec={toBigInt(b.advanceReceivedFineMg)} advPaid={toBigInt(b.advancePaidFineMg)} formatted={formatGrams(b.fineMg)} />
                      </td>
                      {anyFixedPriceSilver && (
                        <td className="text-right">
                          <BucketChip val={toBigInt(b.silverAmountPaise)} advRec={toBigInt(b.advanceReceivedSilverPaise)} advPaid={toBigInt(b.advancePaidSilverPaise)} formatted={formatINR(b.silverAmountPaise)} />
                        </td>
                      )}
                      <td className="text-right">
                        <BucketChip val={toBigInt(b.makingPaise)} advRec={toBigInt(b.advanceReceivedMakingPaise)} advPaid={toBigInt(b.advancePaidMakingPaise)} formatted={formatINR(b.makingPaise)} />
                      </td>
                      <td className="text-right">
                        <BucketChip val={toBigInt(b.piecePaise)} advRec={toBigInt(b.advanceReceivedPiecePaise)} advPaid={toBigInt(b.advancePaidPiecePaise)} formatted={formatINR(b.piecePaise)} />
                      </td>
                      <td className="text-right sd-tabular text-[#68758b]">{b.entriesCount}</td>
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

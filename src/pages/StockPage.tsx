import { useEffect, useMemo, useState } from 'react';
import { Download, PackagePlus, Pencil, Search, ShoppingBag } from 'lucide-react';
import { computeStockSummary } from '../../shared/accounting.ts';
import { formatBusinessDate, formatGrams, getTodayIST, toBigInt } from '../../shared/exact.ts';
import type { CompanyProfile, ItemMaster, LocationScope, StockItemSummary, TransactionRecord } from '../../shared/types.ts';
import { DateSelector } from '../components/DateControls.tsx';
import { Modal } from '../components/Modal.tsx';
import { downloadTablePDF } from '../lib/pdf.ts';

export function StockPage({
  transactions,
  items,
  company,
  locationScope,
  initialItemId,
  onNewInward,
  onNewSaleWithItem,
  onEditItem,
}: {
  transactions: TransactionRecord[];
  items: ItemMaster[];
  company: CompanyProfile;
  locationScope: LocationScope;
  initialItemId?: string | null;
  onNewInward: () => void;
  onNewSaleWithItem: (itemId: string) => void;
  onEditItem: (item: ItemMaster) => void;
}) {
  const [asOfDate, setAsOfDate] = useState(getTodayIST());
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('All categories');
  const [selectedItemId, setSelectedItemId] = useState<string | null>(initialItemId || null);
  const [pdfBusy, setPdfBusy] = useState(false);

  useEffect(() => {
    if (initialItemId) setSelectedItemId(initialItemId);
  }, [initialItemId]);

  const stockRows = useMemo(
    () => computeStockSummary(transactions, items, { asOfDate, locationScope }),
    [transactions, items, asOfDate, locationScope]
  );

  const categories = useMemo(() => {
    const s = new Set<string>();
    for (const r of stockRows) if (r.category) s.add(r.category);
    return ['All categories', ...Array.from(s).sort()];
  }, [stockRows]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return stockRows.filter((r) => {
      if (category !== 'All categories' && r.category !== category) return false;
      if (!q) return true;
      return (
        r.itemName.toLowerCase().includes(q) ||
        r.itemCode.toLowerCase().includes(q) ||
        r.category.toLowerCase().includes(q)
      );
    });
  }, [stockRows, search, category]);

  const totals = useMemo(() => {
    let qty = 0;
    let actual = 0n;
    let fine = 0n;
    for (const r of filtered) {
      qty += r.qty;
      actual += toBigInt(r.actualMg);
      fine += toBigInt(r.fineMg);
    }
    return { codes: filtered.length, qty, actual, fine };
  }, [filtered]);

  const detail: StockItemSummary | null = selectedItemId
    ? stockRows.find((r) => r.itemId === selectedItemId) || null
    : null;
  const masterItem = detail ? items.find((i) => i.id === detail.itemId) || null : null;

  const exportPdf = async () => {
    setPdfBusy(true);
    try {
      await downloadTablePDF({
        filename: `Remaining-stock-${asOfDate}.pdf`,
        title: 'Remaining stock report',
        subtitle: `${locationScope} · As of ${formatBusinessDate(asOfDate)}`,
        company,
        summaryCards: [
          { label: 'Item codes', value: String(totals.codes) },
          { label: 'Quantity', value: String(totals.qty) },
          { label: 'Actual silver', value: formatGrams(totals.actual) },
          { label: 'Fine silver', value: formatGrams(totals.fine) },
        ],
        columns: [
          { header: 'Item', widthRatio: 1.9 },
          { header: 'Item code', widthRatio: 1.1 },
          { header: 'Category', widthRatio: 1.2 },
          { header: 'Quantity', align: 'right', widthRatio: 0.8 },
          { header: 'Actual silver', align: 'right', widthRatio: 1.1 },
          { header: 'Fine silver', align: 'right', widthRatio: 1.1 },
        ],
        rows: filtered.map((r) => [
          r.itemName,
          r.itemCode,
          r.category || '—',
          String(r.qty),
          formatGrams(r.actualMg),
          formatGrams(r.fineMg),
        ]),
        note: 'Loose metal receipts, returns, advances, and settlements appear in the Silver register and do not create jewellery pieces.',
      });
    } finally {
      setPdfBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="sd-main-heading">Stock</h1>
        <div className="flex flex-wrap items-center gap-2.5">
          <DateSelector value={asOfDate} onChange={setAsOfDate} />
          <button type="button" onClick={exportPdf} disabled={pdfBusy} className="sd-btn sd-btn-secondary">
            <Download size={16} />
            <span>{pdfBusy ? 'Preparing…' : 'Download PDF'}</span>
          </button>
          <button type="button" onClick={onNewInward} className="sd-btn sd-btn-primary">
            <PackagePlus size={16} />
            <span>New inward</span>
          </button>
        </div>
      </div>

      {/* 4 metric cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-[var(--sd-gap)]">
        {[
          { label: 'Item codes', value: String(totals.codes) },
          { label: 'Quantity', value: String(totals.qty) },
          { label: 'Actual silver', value: formatGrams(totals.actual) },
          { label: 'Fine silver', value: formatGrams(totals.fine) },
        ].map((c) => (
          <div key={c.label} className="sd-card p-5">
            <div className="text-[13px] text-[#68758b]">{c.label}</div>
            <div className="text-[22px] font-bold text-[#141e35] sd-tabular mt-1">{c.value}</div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5 w-full sm:w-auto">
          <div className="relative w-full sm:w-[290px]">
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#68758b]" />
            <input className="sd-input pl-9" placeholder="Search item, code, category…" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <select className="sd-input !w-auto min-w-[160px]" value={category} onChange={(e) => setCategory(e.target.value)}>
            {categories.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </div>
        <div className="text-[13px] text-[#68758b] sd-tabular">{filtered.length} {filtered.length === 1 ? 'item' : 'items'}</div>
      </div>

      <div className="sd-card overflow-hidden">
        {filtered.length === 0 ? (
          <div className="py-14 text-center text-[14px] text-[#68758b]">
            No stock items found for {locationScope.toLowerCase()} as of {formatBusinessDate(asOfDate)}.
          </div>
        ) : (
          <div className="sd-table-wrap">
            <table className="sd-table">
              <thead>
                <tr>
                  <th>Item</th>
                  <th>Item code</th>
                  <th>Category</th>
                  <th style={{ textAlign: 'right' }}>Quantity</th>
                  <th style={{ textAlign: 'right' }}>Actual silver</th>
                  <th style={{ textAlign: 'right' }}>Fine silver</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((r) => (
                  <tr key={r.itemId} className="sd-row-click" onClick={() => setSelectedItemId(r.itemId)}>
                    <td className="font-semibold text-[#141e35]">{r.itemName}</td>
                    <td className="sd-tabular font-medium">{r.itemCode}</td>
                    <td>{r.category || '—'}</td>
                    <td className="text-right sd-tabular font-medium text-[#141e35]">{r.qty}</td>
                    <td className="text-right sd-tabular">{formatGrams(r.actualMg)}</td>
                    <td className="text-right sd-tabular font-semibold text-[#141e35]">{formatGrams(r.fineMg)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Item stock breakdown modal */}
      <Modal
        open={Boolean(detail)}
        onClose={() => setSelectedItemId(null)}
        title={detail?.itemName || ''}
        subtitle={detail ? `${detail.itemCode} · ${detail.category || 'Uncategorized'} · As of ${formatBusinessDate(asOfDate)}` : ''}
        maxWidth="560px"
        footer={
          detail && (
            <>
              {masterItem && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedItemId(null);
                    onEditItem(masterItem);
                  }}
                  className="sd-btn sd-btn-secondary mr-auto"
                >
                  <Pencil size={15} /> Edit item
                </button>
              )}
              <button type="button" onClick={() => setSelectedItemId(null)} className="sd-btn sd-btn-secondary">Close</button>
              <button
                type="button"
                onClick={() => {
                  const id = detail.itemId;
                  setSelectedItemId(null);
                  onNewSaleWithItem(id);
                }}
                className="sd-btn sd-btn-primary"
              >
                <ShoppingBag size={15} /> New sale
              </button>
            </>
          )
        }
      >
        {detail && (
          <div className="space-y-4">
            <div className="border border-[#e3e8f0] rounded-xl overflow-hidden">
              <table className="sd-table">
                <thead>
                  <tr>
                    <th>Location</th>
                    <th style={{ textAlign: 'right' }}>Quantity</th>
                    <th style={{ textAlign: 'right' }}>Actual silver</th>
                    <th style={{ textAlign: 'right' }}>Fine silver</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td className="font-medium text-[#141e35]">Showroom</td>
                    <td className="text-right sd-tabular">{detail.showroom.qty}</td>
                    <td className="text-right sd-tabular">{formatGrams(detail.showroom.actualMg)}</td>
                    <td className="text-right sd-tabular font-semibold text-[#141e35]">{formatGrams(detail.showroom.fineMg)}</td>
                  </tr>
                  <tr>
                    <td className="font-medium text-[#141e35]">Warehouse</td>
                    <td className="text-right sd-tabular">{detail.warehouse.qty}</td>
                    <td className="text-right sd-tabular">{formatGrams(detail.warehouse.actualMg)}</td>
                    <td className="text-right sd-tabular font-semibold text-[#141e35]">{formatGrams(detail.warehouse.fineMg)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p className="text-[12.5px] text-[#68758b]">
              Loose metal receipts, returns, advances, and settlements are tracked in Silver register and never create jewellery pieces.
            </p>
          </div>
        )}
      </Modal>
    </div>
  );
}

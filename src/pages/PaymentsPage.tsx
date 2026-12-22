import { useEffect, useMemo, useState } from 'react';
import { ReceiptText } from 'lucide-react';
import { computePartyBalance } from '../../shared/accounting.ts';
import { PAYMENT_MODES } from '../../shared/constants.ts';
import { computeFineMg, formatGrams, getTodayIST, parseGramsToMg, parsePurityToMilli, toBigInt } from '../../shared/exact.ts';
import type { Customer, LocationScope, PaymentMode, PhysicalLocation, TransactionRecord } from '../../shared/types.ts';
import { api, createIdempotencyKey } from '../lib/api.ts';

type DirectType =
  | 'making_received'
  | 'making_transferred'
  | 'pure_silver_return'
  | 'piece_received'
  | 'piece_transferred';

const DIRECT_LABELS: { value: DirectType; label: string }[] = [
  { value: 'making_received', label: 'Making charges received' },
  { value: 'making_transferred', label: 'Making charges transferred' },
  { value: 'pure_silver_return', label: 'Pure silver return' },
  { value: 'piece_received', label: 'Per-piece payment received' },
  { value: 'piece_transferred', label: 'Per-piece payment transferred' },
];

export function PaymentsPage({
  activeTab,
  onTabChange,
  locationScope,
  customers,
  transactions,
  onGoAllTransactions,
  onSaved,
}: {
  activeTab: string;
  onTabChange: (tab: string) => void;
  locationScope: LocationScope;
  customers: Customer[];
  transactions: TransactionRecord[];
  onGoAllTransactions: () => void;
  onSaved: (tx: TransactionRecord) => void;
}) {
  const currentTab = activeTab === 'Expense' ? 'Expense' : 'Direct payments';
  const defaultLoc: PhysicalLocation = locationScope === 'Warehouse' ? 'Warehouse' : 'Showroom';

  const [businessDate, setBusinessDate] = useState(getTodayIST());
  const [location, setLocation] = useState<PhysicalLocation>(defaultLoc);
  const [partyId, setPartyId] = useState('');
  const [directType, setDirectType] = useState<DirectType>('making_received');
  const [amount, setAmount] = useState('');
  const [mode, setMode] = useState<PaymentMode>('Cash');
  const [gross, setGross] = useState('');
  const [purity, setPurity] = useState('100');
  const [reason, setReason] = useState('');
  const [allocationNote, setAllocationNote] = useState('');
  const [remarks, setRemarks] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [idemKey, setIdemKey] = useState(() => createIdempotencyKey('pay'));

  useEffect(() => {
    if (locationScope === 'Showroom' || locationScope === 'Warehouse') {
      setLocation(locationScope);
    }
  }, [locationScope]);

  const finePreview = useMemo(() => {
    const g = parseGramsToMg(gross, { allowEmpty: true });
    const p = parsePurityToMilli(purity, { allowEmpty: true });
    if (!g.ok || g.value <= 0n || !p.ok) return 0n;
    return computeFineMg(g.value, p.value);
  }, [gross, purity]);

  const partyFineBal = useMemo(() => {
    if (!partyId || directType !== 'pure_silver_return') return null;
    return computePartyBalance(transactions, partyId, { asOfDate: businessDate, locationScope: location });
  }, [transactions, partyId, directType, businessDate, location]);

  const needsAllocationNote = Boolean(
    directType === 'pure_silver_return' &&
      partyId &&
      partyFineBal &&
      (toBigInt(partyFineBal.fineMg) >= 0n || -toBigInt(partyFineBal.fineMg) < finePreview)
  );

  const reset = () => {
    setAmount('');
    setGross('');
    setPurity('100');
    setReason('');
    setAllocationNote('');
    setRemarks('');
    setError('');
    setIdemKey(createIdempotencyKey('pay'));
  };

  const handleSave = async () => {
    setError('');
    setSaving(true);
    try {
      let res: { transaction: TransactionRecord };
      if (currentTab === 'Direct payments') {
        if (!partyId) {
          setError('Select a Customer / Party.');
          setSaving(false);
          return;
        }
        if (needsAllocationNote && !allocationNote.trim()) {
          setError('Party does not have matching silver credit at this location. Enter an explicit allocation note.');
          setSaving(false);
          return;
        }
        res = await api.postDirectPayment({
          idempotencyKey: idemKey,
          transactionType: directType,
          businessDate,
          partyId,
          location,
          amount,
          paymentMode: mode,
          grossGrams: gross,
          purity,
          remarks,
          allocationNote: allocationNote.trim(),
        });
      } else {
        if (!reason.trim()) {
          setError('Reason for expense is required.');
          setSaving(false);
          return;
        }
        res = await api.postExpense({
          idempotencyKey: idemKey,
          businessDate,
          location,
          amount,
          paymentMode: mode,
          reason: reason.trim(),
          remarks,
        });
      }
      reset();
      onSaved(res.transaction);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5 max-w-[880px]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="sd-main-heading">Payments &amp; adjustments</h1>
        <button type="button" onClick={onGoAllTransactions} className="sd-btn sd-btn-secondary">
          <ReceiptText size={16} />
          <span>All transactions</span>
        </button>
      </div>

      <div className="flex items-center gap-1 border-b border-[#e3e8f0]">
        {['Direct payments', 'Expense'].map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => {
              setError('');
              onTabChange(t);
            }}
            className={`px-4 py-2.5 text-[14px] font-medium border-b-2 cursor-pointer transition-colors ${
              currentTab === t ? 'border-[#245ef5] text-[#215df3]' : 'border-transparent text-[#68758b] hover:text-[#141e35]'
            }`}
          >
            {t}
          </button>
        ))}
      </div>

      <div className="sd-card p-[22px] space-y-4">
        {error && (
          <div className="rounded-lg bg-[#fff0f2] border border-[#f5c2c9] px-3.5 py-2.5 text-[13px] text-[#be243b]">
            {error}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div>
            <label className="sd-label">Date <span className="text-[#c82034]">*</span></label>
            <input type="date" className="sd-input sd-tabular" value={businessDate} onChange={(e) => setBusinessDate(e.target.value)} />
          </div>
          <div>
            <label className="sd-label">Location <span className="text-[#c82034]">*</span></label>
            <select className="sd-input" value={location} onChange={(e) => setLocation(e.target.value as PhysicalLocation)}>
              <option value="Showroom">Showroom</option>
              <option value="Warehouse">Warehouse</option>
            </select>
          </div>
        </div>

        {currentTab === 'Direct payments' ? (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label className="sd-label">Transaction type</label>
                <select className="sd-input" value={directType} onChange={(e) => setDirectType(e.target.value as DirectType)}>
                  {DIRECT_LABELS.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}
                </select>
              </div>
              <div>
                <label className="sd-label">Customer / Party <span className="text-[#c82034]">*</span></label>
                <select className="sd-input" value={partyId} onChange={(e) => setPartyId(e.target.value)}>
                  <option value="">Select customer / party…</option>
                  {customers.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.code})</option>)}
                </select>
              </div>
            </div>

            {directType === 'pure_silver_return' ? (
              <div className="space-y-3.5">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                  <div>
                    <label className="sd-label">Gross weight (g) <span className="text-[#c82034]">*</span></label>
                    <input className="sd-input sd-tabular text-right" inputMode="decimal" value={gross} onChange={(e) => setGross(e.target.value)} placeholder="0.000" />
                  </div>
                  <div>
                    <label className="sd-label">Purity / touch (%)</label>
                    <input className="sd-input sd-tabular text-right" inputMode="decimal" value={purity} onChange={(e) => setPurity(e.target.value)} />
                  </div>
                  <div>
                    <label className="sd-label">Fine silver</label>
                    <input className="sd-input sd-tabular text-right" readOnly value={formatGrams(finePreview)} />
                  </div>
                </div>
                {needsAllocationNote && (
                  <div className="rounded-lg bg-[#fff7ea] border border-[#f5d7a3] p-3.5 space-y-2">
                    <div className="text-[12.5px] font-medium text-[#9a5b00]">
                      Current fine silver balance at {location}: {formatGrams(partyFineBal?.fineMg || '0')}. Since this return exceeds available party credit / advance received, explain the allocation below.
                    </div>
                    <input
                      className="sd-input"
                      placeholder="Explicit allocation / explanation (required)"
                      value={allocationNote}
                      onChange={(e) => setAllocationNote(e.target.value)}
                    />
                  </div>
                )}
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="sd-label">Amount (₹) <span className="text-[#c82034]">*</span></label>
                  <input className="sd-input sd-tabular text-right" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0" />
                </div>
                <div>
                  <label className="sd-label">Payment mode</label>
                  <select className="sd-input" value={mode} onChange={(e) => setMode(e.target.value as PaymentMode)}>
                    {PAYMENT_MODES.map((m) => <option key={m} value={m}>{m}</option>)}
                  </select>
                </div>
              </div>
            )}
          </>
        ) : (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label className="sd-label">Expense amount (₹) <span className="text-[#c82034]">*</span></label>
                <input className="sd-input sd-tabular text-right" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0" />
              </div>
              <div>
                <label className="sd-label">Payment mode</label>
                <select className="sd-input" value={mode} onChange={(e) => setMode(e.target.value as PaymentMode)}>
                  {PAYMENT_MODES.map((m) => <option key={m} value={m}>{m}</option>)}
                </select>
              </div>
            </div>
            <div>
              <label className="sd-label">Reason for expense <span className="text-[#c82034]">*</span></label>
              <input className="sd-input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Packaging, courier, tea, electricity" />
            </div>
          </>
        )}

        <div>
          <label className="sd-label">Remarks / Transaction ID</label>
          <input className="sd-input" maxLength={300} value={remarks} onChange={(e) => setRemarks(e.target.value)} placeholder="Optional note" />
        </div>

        <div className="flex flex-wrap justify-end gap-2.5 pt-2 border-t border-[#edf1f7]">
          <button type="button" onClick={reset} className="sd-btn sd-btn-secondary">Clear form</button>
          <button type="button" onClick={handleSave} disabled={saving} className="sd-btn sd-btn-primary">
            {saving ? 'Saving…' : currentTab === 'Expense' ? 'Save expense' : 'Save payment'}
          </button>
        </div>
      </div>
    </div>
  );
}

import { useEffect, useMemo, useState } from 'react';
import { Plus, ReceiptText, Trash2, UserRoundPlus } from 'lucide-react';
import {
  computeInvoiceDraft,
  computePartyBalance,
  computeStockSummary,
  validateCashAgainstSilverSplit,
  type DraftLineInput,
  type DraftPacketInput,
} from '../../shared/accounting.ts';
import { PAYMENT_MODES } from '../../shared/constants.ts';
import {
  computeFineMg,
  formatBusinessDate,
  formatGrams,
  formatINR,
  formatRatePerGram,
  getTodayIST,
  mgToString,
  parseGramsToMg,
  parsePurityToMilli,
  parseRupeesToPaise,
  toBigInt,
} from '../../shared/exact.ts';
import type {
  BillingMethod,
  Customer,
  ItemMaster,
  LocationScope,
  PacketPreset,
  PaymentMode,
  PhysicalLocation,
  TransactionRecord,
} from '../../shared/types.ts';
import { api, createIdempotencyKey } from '../lib/api.ts';

function newPacket(): DraftPacketInput {
  return { id: `pk_${Math.random().toString(36).slice(2, 9)}`, presetId: null, weightEach: '', count: '1' };
}

function newLine(defaultItem?: ItemMaster): DraftLineInput {
  return {
    id: `ln_${Math.random().toString(36).slice(2, 9)}`,
    itemCode: defaultItem?.code || '',
    qty: '1',
    billingMethod: defaultItem?.defaultBillingMethod || 'By weight',
    grossGrams: '',
    purity: '100',
    silverRate: '',
    silverDiscount: '',
    makingRate: '',
    makingDiscount: '',
    unitPrice: '',
    packets: [],
  };
}

export function TradeEntryPage({
  direction,
  activeTab,
  onTabChange,
  locationScope,
  customers,
  items,
  packets,
  transactions,
  preselectPartyId,
  preselectItemId,
  onGoAllTransactions,
  onOpenAddCustomer,
  onOpenAddItem,
  onSaved,
  onDirtyChange,
}: {
  direction: 'inward' | 'outward';
  activeTab: string;
  onTabChange: (tab: string) => void;
  locationScope: LocationScope;
  customers: Customer[];
  items: ItemMaster[];
  packets: PacketPreset[];
  transactions: TransactionRecord[];
  preselectPartyId?: string | null;
  preselectItemId?: string | null;
  onGoAllTransactions: () => void;
  onOpenAddCustomer: (onCreated: (c: Customer) => void) => void;
  onOpenAddItem: (onCreated: (it: ItemMaster) => void) => void;
  onSaved: (tx: TransactionRecord) => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const isInward = direction === 'inward';
  const advTabLabel = isInward ? 'Customer advance deposit' : 'Customer advance payment';
  const tabs = ['Jewellery / Bullion', advTabLabel, 'Payment'];
  const currentTab = tabs.includes(activeTab) ? activeTab : tabs[0];

  const defaultLoc: PhysicalLocation = locationScope === 'Warehouse' ? 'Warehouse' : 'Showroom';

  // Common state
  const [businessDate, setBusinessDate] = useState(getTodayIST());
  const [location, setLocation] = useState<PhysicalLocation>(defaultLoc);
  const [partyId, setPartyId] = useState(preselectPartyId || '');
  const [partyQuery, setPartyQuery] = useState('');
  const [partyDropdownOpen, setPartyDropdownOpen] = useState(false);
  const [remarks, setRemarks] = useState('');
  const [saving, setSaving] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);
  const [idemKey, setIdemKey] = useState(() => createIdempotencyKey(direction));

  // Invoice lines
  const [lines, setLines] = useState<DraftLineInput[]>(() => {
    const preItem = preselectItemId ? items.find((i) => i.id === preselectItemId) : undefined;
    return [newLine(preItem)];
  });

  // Advance state
  const [advKind, setAdvKind] = useState<'silver_metal' | 'making_charges'>('silver_metal');
  const [advGross, setAdvGross] = useState('');
  const [advPurity, setAdvPurity] = useState('100');
  const [advAmount, setAdvAmount] = useState('');
  const [advMode, setAdvMode] = useState<PaymentMode>('Cash');

  // Payment / Settlement state
  const [settlementMethod, setSettlementMethod] = useState<'physical_silver' | 'cash_against_silver'>('physical_silver');
  const [payMode, setPayMode] = useState<PaymentMode>('Cash');
  const [physGross, setPhysGross] = useState('');
  const [physPurity, setPhysPurity] = useState('100');
  const [physMaking, setPhysMaking] = useState('');
  const [physPiece, setPhysPiece] = useState('');
  const [physCourier, setPhysCourier] = useState('');

  // Cash against silver state
  const [cashTotal, setCashTotal] = useState('');
  const [cashPricedSilver, setCashPricedSilver] = useState('');
  const [cashRateCutAmt, setCashRateCutAmt] = useState('');
  const [cashRatePerGram, setCashRatePerGram] = useState('');
  const [cashMaking, setCashMaking] = useState('');
  const [cashPiece, setCashPiece] = useState('');
  const [cashCourier, setCashCourier] = useState('');
  const [linkedInvoiceId, setLinkedInvoiceId] = useState('');

  useEffect(() => {
    if (locationScope === 'Showroom' || locationScope === 'Warehouse') {
      setLocation(locationScope);
    }
  }, [locationScope]);

  useEffect(() => {
    if (preselectPartyId) {
      setPartyId(preselectPartyId);
      const c = customers.find((x) => x.id === preselectPartyId);
      if (c) setPartyQuery(c.name);
    }
  }, [preselectPartyId, customers]);

  useEffect(() => {
    if (preselectItemId) {
      const it = items.find((i) => i.id === preselectItemId);
      if (it) {
        setLines((prev) => {
          if (prev.length === 1 && !prev[0].itemCode) {
            return [newLine(it)];
          }
          return prev;
        });
      }
    }
  }, [preselectItemId, items]);

  const selectedParty = customers.find((c) => c.id === partyId) || null;
  const filteredParties = useMemo(() => {
    const q = partyQuery.trim().toLowerCase();
    if (!q) return customers.slice(0, 8);
    return customers
      .filter((c) => c.name.toLowerCase().includes(q) || c.code.toLowerCase().includes(q) || c.mobile.includes(q))
      .slice(0, 8);
  }, [customers, partyQuery]);

  // Stock availability lookup for selected location & date (including open weighed lots)
  const stockByCode = useMemo(() => {
    const summary = computeStockSummary(transactions, items, { asOfDate: businessDate, locationScope: location });
    const m = new Map<string, { qty: number; actualMg: string; fineMg: string; lots: (typeof summary)[number]['lots'] }>();
    for (const s of summary) {
      m.set(s.itemCode.toUpperCase(), { qty: s.qty, actualMg: s.actualMg, fineMg: s.fineMg, lots: s.lots });
    }
    return m;
  }, [transactions, items, businessDate, location]);

  // Open priced invoices for this party (for conditional priced silver selector)
  const partyPricedInvoices = useMemo(() => {
    if (!partyId) return [];
    const expectedType = isInward ? 'jewellery_sale' : 'jewellery_purchase';
    return transactions.filter(
      (t) =>
        t.partyId === partyId &&
        t.type === expectedType &&
        !t.isReversal &&
        !t.reversedByTxId &&
        toBigInt(t.silverAmountPaise) > 0n
    );
  }, [transactions, partyId, isInward]);

  // Party balance BEFORE entry
  const currentPartyBalance = useMemo(() => {
    if (!partyId) return null;
    return computePartyBalance(transactions, partyId, { asOfDate: businessDate, locationScope: location });
  }, [transactions, partyId, businessDate, location]);

  // Live invoice calculation
  const invoiceCalc = useMemo(
    () => computeInvoiceDraft(lines, items, packets, { allowEmptyItemCode: true }),
    [lines, items, packets]
  );

  // Live advance calculation
  const advFinePreviewMg = useMemo(() => {
    if (advKind !== 'silver_metal') return 0n;
    const g = parseGramsToMg(advGross, { allowEmpty: true });
    const p = parsePurityToMilli(advPurity, { allowEmpty: true });
    if (!g.ok || g.value <= 0n || !p.ok) return 0n;
    return computeFineMg(g.value, p.value);
  }, [advKind, advGross, advPurity]);

  // Live physical settlement preview
  const physFinePreviewMg = useMemo(() => {
    const g = parseGramsToMg(physGross, { allowEmpty: true });
    const p = parsePurityToMilli(physPurity, { allowEmpty: true });
    if (!g.ok || g.value <= 0n || !p.ok) return 0n;
    return computeFineMg(g.value, p.value);
  }, [physGross, physPurity]);

  // Live cash-against-silver split preview
  const cashSplitPreview = useMemo(
    () =>
      validateCashAgainstSilverSplit({
        totalAmount: cashTotal,
        pricedSilverAmount: cashPricedSilver,
        rateCutAmount: cashRateCutAmt,
        ratePerGram: cashRatePerGram,
        makingAmount: cashMaking,
        pieceAmount: cashPiece,
        courierAmount: cashCourier,
      }),
    [cashTotal, cashPricedSilver, cashRateCutAmt, cashRatePerGram, cashMaking, cashPiece, cashCourier]
  );

  // Projected After-entry balance
  const afterEntry = useMemo(() => {
    if (!currentPartyBalance) return null;
    let fine = toBigInt(currentPartyBalance.fineMg);
    let silverAmt = toBigInt(currentPartyBalance.silverAmountPaise);
    let making = toBigInt(currentPartyBalance.makingPaise);
    let piece = toBigInt(currentPartyBalance.piecePaise);
    const dirSign = isInward ? -1n : 1n;

    if (currentTab === 'Jewellery / Bullion') {
      fine += dirSign * invoiceCalc.unpricedFineMg;
      silverAmt += dirSign * invoiceCalc.silverAmountPaise;
      making += dirSign * invoiceCalc.makingChargesPaise;
      piece += dirSign * invoiceCalc.pieceAmountPaise;
    } else if (currentTab === advTabLabel) {
      if (advKind === 'silver_metal') fine += dirSign * advFinePreviewMg;
      else {
        const a = parseRupeesToPaise(advAmount, { allowEmpty: true });
        if (a.ok) making += dirSign * a.value;
      }
    } else if (currentTab === 'Payment') {
      if (settlementMethod === 'physical_silver') {
        fine += dirSign * physFinePreviewMg;
        const m = parseRupeesToPaise(physMaking, { allowEmpty: true });
        const pc = parseRupeesToPaise(physPiece, { allowEmpty: true });
        if (m.ok) making += dirSign * m.value;
        if (pc.ok) piece += dirSign * pc.value;
      } else {
        fine += dirSign * cashSplitPreview.rateCutWeightMg;
        silverAmt += dirSign * cashSplitPreview.pricedPaise;
        making += dirSign * cashSplitPreview.makingPaise;
        piece += dirSign * cashSplitPreview.piecePaise;
      }
    }
    return { fine, silverAmt, making, piece };
  }, [
    currentPartyBalance, currentTab, advTabLabel, isInward, invoiceCalc,
    advKind, advFinePreviewMg, advAmount, settlementMethod, physFinePreviewMg,
    physMaking, physPiece, cashSplitPreview,
  ]);

  const isDirty = Boolean(
    partyId ||
      remarks ||
      advGross ||
      advAmount ||
      physGross ||
      physMaking ||
      physPiece ||
      physCourier ||
      cashTotal ||
      cashPricedSilver ||
      cashRateCutAmt ||
      cashMaking ||
      cashPiece ||
      cashCourier ||
      lines.some((l) => l.itemCode || l.grossGrams || l.unitPrice || l.packets.length > 0)
  );

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  const clearForm = (skipConfirm = false) => {
    if (!skipConfirm && isDirty && !confirmClear) {
      setConfirmClear(true);
      return;
    }
    setConfirmClear(false);
    setPartyId('');
    setPartyQuery('');
    setRemarks('');
    setLines([newLine()]);
    setAdvGross('');
    setAdvPurity('100');
    setAdvAmount('');
    setPhysGross('');
    setPhysPurity('100');
    setPhysMaking('');
    setPhysPiece('');
    setPhysCourier('');
    setCashTotal('');
    setCashPricedSilver('');
    setCashRateCutAmt('');
    setCashRatePerGram('');
    setCashMaking('');
    setCashPiece('');
    setCashCourier('');
    setLinkedInvoiceId('');
    setSubmitError('');
    setIdemKey(createIdempotencyKey(direction));
  };

  const updateLine = (id: string, patch: Partial<DraftLineInput>) => {
    setLines((prev) => prev.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  };

  const handleSave = async () => {
    setSubmitError('');
    if (!partyId) {
      setSubmitError('Select a Customer / Party first.');
      return;
    }

    setSaving(true);
    try {
      let res: { transaction: TransactionRecord };
      if (currentTab === 'Jewellery / Bullion') {
        const strict = computeInvoiceDraft(lines, items, packets);
        if (!strict.valid) {
          setSubmitError(strict.errorList[0]);
          setSaving(false);
          return;
        }
        res = await api.postInvoice({
          idempotencyKey: idemKey,
          direction,
          businessDate,
          partyId,
          location,
          remarks,
          lines,
        });
      } else if (currentTab === advTabLabel) {
        res = await api.postAdvance({
          idempotencyKey: idemKey,
          direction,
          businessDate,
          partyId,
          location,
          advanceKind: advKind,
          grossGrams: advGross,
          purity: advPurity,
          amount: advAmount,
          paymentMode: advMode,
          remarks,
        });
      } else {
        if (settlementMethod === 'cash_against_silver' && !cashSplitPreview.ok) {
          setSubmitError(cashSplitPreview.error || 'Split total must match payment amount.');
          setSaving(false);
          return;
        }
        res = await api.postSettlement({
          idempotencyKey: idemKey,
          direction,
          settlementMethod,
          businessDate,
          partyId,
          location,
          remarks,
          grossGrams: physGross,
          purity: physPurity,
          paymentMode: payMode,
          totalAmount: cashTotal,
          pricedSilverAmount: cashPricedSilver,
          rateCutAmount: cashRateCutAmt,
          ratePerGram: cashRatePerGram,
          makingAmount: settlementMethod === 'physical_silver' ? physMaking : cashMaking,
          pieceAmount: settlementMethod === 'physical_silver' ? physPiece : cashPiece,
          courierAmount: settlementMethod === 'physical_silver' ? physCourier : cashCourier,
          linkedInvoiceId: linkedInvoiceId || null,
        });
      }
      clearForm(true);
      onSaved(res.transaction);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Could not save entry.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="sd-main-heading">{isInward ? 'Inwards' : 'Outwards'}</h1>
        <button type="button" onClick={onGoAllTransactions} className="sd-btn sd-btn-secondary">
          <ReceiptText size={16} />
          <span>All transactions</span>
        </button>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-1 border-b border-[#e3e8f0] overflow-x-auto">
        {tabs.map((tab, idx) => {
          const active = currentTab === tab;
          return (
            <button
              key={tab}
              type="button"
              onClick={() => {
                setSubmitError('');
                onTabChange(tab);
              }}
              className={`px-4 py-2.5 text-[14px] font-medium border-b-2 transition-colors whitespace-nowrap cursor-pointer ${
                active
                  ? 'border-[#245ef5] text-[#215df3]'
                  : 'border-transparent text-[#68758b] hover:text-[#141e35]'
              }`}
            >
              {idx === 1 ? (
                <>
                  <span className="hidden sm:inline">{tab}</span>
                  <span className="sm:hidden">Advance</span>
                </>
              ) : (
                tab
              )}
            </button>
          );
        })}
      </div>

      {submitError && (
        <div className="rounded-xl bg-[#fff0f2] border border-[#f5c2c9] px-4 py-3 text-[13.5px] font-medium text-[#be243b]">
          {submitError}
        </div>
      )}

      <div className="sd-entry-layout">
        {/* Main stacked form */}
        <div className="space-y-5 min-w-0">
          {/* Party details */}
          <div className="sd-card p-[22px] space-y-4">
            <h2 className="sd-section-heading">Party details</h2>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
              <div>
                <label className="sd-label">Date <span className="text-[#c82034]">*</span></label>
                <input
                  type="date"
                  className="sd-input sd-tabular"
                  value={businessDate}
                  onChange={(e) => setBusinessDate(e.target.value)}
                />
              </div>

              <div className="sm:col-span-1 relative">
                <label className="sd-label">Customer / Party <span className="text-[#c82034]">*</span></label>
                <input
                  type="text"
                  className="sd-input"
                  placeholder="Search party name or ID…"
                  value={selectedParty && !partyDropdownOpen ? `${selectedParty.name} (${selectedParty.code})` : partyQuery}
                  onFocus={() => {
                    setPartyDropdownOpen(true);
                    if (selectedParty) setPartyQuery(selectedParty.name);
                  }}
                  onBlur={() => setTimeout(() => setPartyDropdownOpen(false), 160)}
                  onChange={(e) => {
                    setPartyQuery(e.target.value);
                    setPartyId('');
                    setPartyDropdownOpen(true);
                  }}
                />
                {partyDropdownOpen && (
                  <div
                    className="absolute left-0 right-0 mt-1 bg-white border border-[#e3e8f0] rounded-[10px] py-1 z-30 max-h-[220px] overflow-y-auto"
                    style={{ boxShadow: '0 10px 26px rgba(20, 30, 53, 0.14)' }}
                  >
                    {filteredParties.length === 0 ? (
                      <div className="px-3 py-2 text-[13px] text-[#68758b]">No matching parties.</div>
                    ) : (
                      filteredParties.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onMouseDown={() => {
                            setPartyId(c.id);
                            setPartyQuery(c.name);
                            setPartyDropdownOpen(false);
                          }}
                          className="w-full px-3 py-2 text-left text-[13.5px] hover:bg-[#eaf1ff] flex justify-between items-center cursor-pointer"
                        >
                          <span className="font-medium text-[#141e35] truncate">{c.name}</span>
                          <span className="text-[12px] text-[#68758b] sd-tabular ml-2">{c.code}</span>
                        </button>
                      ))
                    )}
                  </div>
                )}
              </div>

              <div>
                <label className="sd-label">Location <span className="text-[#c82034]">*</span></label>
                <select
                  className="sd-input"
                  value={location}
                  onChange={(e) => setLocation(e.target.value as PhysicalLocation)}
                >
                  <option value="Showroom">Showroom</option>
                  <option value="Warehouse">Warehouse</option>
                </select>
              </div>
            </div>

            <div>
              <button
                type="button"
                onClick={() =>
                  onOpenAddCustomer((created) => {
                    setPartyId(created.id);
                    setPartyQuery(created.name);
                  })
                }
                className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[#245ef5] hover:underline cursor-pointer"
              >
                <UserRoundPlus size={15} />
                <span>Add customer</span>
              </button>
            </div>
          </div>

          {/* TAB 1: Jewellery / Bullion */}
          {currentTab === 'Jewellery / Bullion' && (
            <>
              {lines.map((line, idx) => {
                const codeUp = line.itemCode.trim().toUpperCase();
                const matchedItem = items.find((it) => it.code.toUpperCase() === codeUp);
                const avail = codeUp ? stockByCode.get(codeUp) : undefined;
                const computedLine = invoiceCalc.lines[idx];
                const unknownCode = codeUp !== '' && !matchedItem;

                return (
                  <div key={line.id} className="sd-card p-[22px] space-y-4">
                    <div className="flex items-center justify-between gap-3">
                      <h3 className="sd-section-heading">Item {idx + 1}</h3>
                      {lines.length > 1 && (
                        <button
                          type="button"
                          onClick={() => setLines((prev) => prev.filter((x) => x.id !== line.id))}
                          className="text-[13px] font-medium text-[#be243b] hover:underline inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Trash2 size={14} /> Remove
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-3.5">
                      <div className="sm:col-span-4">
                        <label className="sd-label">Item code <span className="text-[#c82034]">*</span></label>
                        <input
                          list={`sd-items-${line.id}`}
                          className="sd-input uppercase"
                          placeholder="Type or select code"
                          value={line.itemCode}
                          onChange={(e) => {
                            const val = e.target.value.toUpperCase();
                            const found = items.find((it) => it.code.toUpperCase() === val.trim());
                            updateLine(line.id, {
                              itemCode: val,
                              ...(found ? { billingMethod: found.defaultBillingMethod } : {}),
                            });
                          }}
                        />
                        <datalist id={`sd-items-${line.id}`}>
                          {items.map((it) => (
                            <option key={it.id} value={it.code}>
                              {it.name}
                            </option>
                          ))}
                        </datalist>
                        {unknownCode && (
                          <div className="mt-1 flex items-center justify-between gap-2 text-[12px] text-[#be243b]">
                            <span>Unknown code</span>
                            <button
                              type="button"
                              onClick={() =>
                                onOpenAddItem((created) => {
                                  updateLine(line.id, {
                                    itemCode: created.code,
                                    billingMethod: created.defaultBillingMethod,
                                  });
                                })
                              }
                              className="text-[#245ef5] font-medium hover:underline cursor-pointer"
                            >
                              Add item
                            </button>
                          </div>
                        )}
                        {avail && (
                          <div className="mt-1 text-[11.5px] text-[#68758b] sd-tabular">
                            Avail: {avail.qty} pcs · {formatGrams(avail.actualMg)}
                          </div>
                        )}
                      </div>

                      <div className="sm:col-span-4">
                        <label className="sd-label">Item name</label>
                        <input className="sd-input" readOnly value={matchedItem?.name || ''} placeholder="Auto-filled from code" />
                      </div>

                      <div className="sm:col-span-2">
                        <label className="sd-label">Quantity <span className="text-[#c82034]">*</span></label>
                        <input
                          className="sd-input sd-tabular text-right"
                          inputMode="numeric"
                          value={line.qty}
                          onChange={(e) => updateLine(line.id, { qty: e.target.value })}
                        />
                      </div>

                      <div className="sm:col-span-2">
                        <label className="sd-label">Billing</label>
                        <select
                          className="sd-input !px-2"
                          value={line.billingMethod}
                          onChange={(e) => updateLine(line.id, { billingMethod: e.target.value as BillingMethod })}
                        >
                          <option value="By weight">By weight</option>
                          <option value="Per piece">Per piece</option>
                        </select>
                      </div>
                    </div>

                    {line.billingMethod === 'By weight' ? (
                      <>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                          <div>
                            <label className="sd-label">Gross weight with packets (g) <span className="text-[#c82034]">*</span></label>
                            <input
                              className="sd-input sd-tabular text-right"
                              inputMode="decimal"
                              placeholder="0.000"
                              value={line.grossGrams}
                              onChange={(e) => updateLine(line.id, { grossGrams: e.target.value })}
                            />
                          </div>
                          <div>
                            <label className="sd-label">Purity / touch (%) <span className="text-[#c82034]">*</span></label>
                            <input
                              className="sd-input sd-tabular text-right"
                              inputMode="decimal"
                              placeholder="100"
                              value={line.purity}
                              onChange={(e) => updateLine(line.id, { purity: e.target.value })}
                            />
                          </div>
                        </div>

                        {/* Packet deductions */}
                        <div className="rounded-xl bg-[#f8fafd] border border-[#e3e8f0] p-3.5 space-y-2.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[13px] font-semibold text-[#141e35]">Packet deductions</span>
                            <button
                              type="button"
                              onClick={() => updateLine(line.id, { packets: [...line.packets, newPacket()] })}
                              className="text-[12.5px] font-medium text-[#245ef5] hover:underline inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Plus size={14} /> Add packet
                            </button>
                          </div>

                          {line.packets.map((pkt) => {
                            const w = parseGramsToMg(pkt.weightEach, { allowEmpty: true });
                            const c = Number(pkt.count) || 0;
                            const totalMg = w.ok && w.value > 0n && c > 0 ? w.value * BigInt(Math.floor(c)) : 0n;
                            return (
                              <div key={pkt.id} className="grid grid-cols-12 gap-2 items-end">
                                <div className="col-span-12 sm:col-span-4">
                                  <label className="text-[11.5px] text-[#68758b] block mb-1">Packet type</label>
                                  <select
                                    className="sd-input !min-h-[36px] !text-[13px]"
                                    value={pkt.presetId || ''}
                                    onChange={(e) => {
                                      const pid = e.target.value || null;
                                      const preset = pid ? packets.find((x) => x.id === pid) : null;
                                      updateLine(line.id, {
                                        packets: line.packets.map((x) =>
                                          x.id === pkt.id
                                            ? {
                                                ...x,
                                                presetId: pid,
                                                weightEach: preset ? mgToString(BigInt(preset.weightMg)) : x.weightEach,
                                              }
                                            : x
                                        ),
                                      });
                                    }}
                                  >
                                    <option value="">Packet (custom weight)</option>
                                    {packets.map((pr) => (
                                      <option key={pr.id} value={pr.id}>
                                        {pr.name} ({formatGrams(pr.weightMg)})
                                      </option>
                                    ))}
                                  </select>
                                </div>
                                <div className="col-span-4 sm:col-span-3">
                                  <label className="text-[11.5px] text-[#68758b] block mb-1">Weight each (g)</label>
                                  <input
                                    className="sd-input !min-h-[36px] !text-[13px] sd-tabular text-right"
                                    inputMode="decimal"
                                    placeholder="0.180"
                                    value={pkt.weightEach}
                                    onChange={(e) =>
                                      updateLine(line.id, {
                                        packets: line.packets.map((x) =>
                                          x.id === pkt.id ? { ...x, weightEach: e.target.value } : x
                                        ),
                                      })
                                    }
                                  />
                                </div>
                                <div className="col-span-3 sm:col-span-2">
                                  <label className="text-[11.5px] text-[#68758b] block mb-1">Packets</label>
                                  <input
                                    className="sd-input !min-h-[36px] !text-[13px] sd-tabular text-right"
                                    inputMode="numeric"
                                    value={pkt.count}
                                    onChange={(e) =>
                                      updateLine(line.id, {
                                        packets: line.packets.map((x) =>
                                          x.id === pkt.id ? { ...x, count: e.target.value } : x
                                        ),
                                      })
                                    }
                                  />
                                </div>
                                <div className="col-span-4 sm:col-span-2">
                                  <label className="text-[11.5px] text-[#68758b] block mb-1">Total weight</label>
                                  <div className="h-[36px] flex items-center justify-end text-[13px] font-medium text-[#141e35] sd-tabular">
                                    {formatGrams(totalMg)}
                                  </div>
                                </div>
                                <div className="col-span-1 flex justify-end">
                                  <button
                                    type="button"
                                    aria-label="Remove packet"
                                    onClick={() =>
                                      updateLine(line.id, {
                                        packets: line.packets.filter((x) => x.id !== pkt.id),
                                      })
                                    }
                                    className="w-8 h-9 flex items-center justify-center text-[#be243b] hover:bg-[#fff0f2] rounded-md cursor-pointer"
                                  >
                                    <Trash2 size={14} />
                                  </button>
                                </div>
                              </div>
                            );
                          })}

                          {/* Running strip */}
                          <div className="flex flex-wrap gap-x-6 gap-y-1 pt-2 border-t border-[#e3e8f0] text-[12.5px] sd-tabular">
                            <span>Packets: <strong className="text-[#141e35]">{formatGrams(computedLine?.packetTotalMg || '0')}</strong></span>
                            <span>Actual silver: <strong className="text-[#141e35]">{formatGrams(computedLine?.actualMg || '0')}</strong></span>
                            <span>Fine silver: <strong className="text-[#141e35]">{formatGrams(computedLine?.fineMg || '0')}</strong></span>
                          </div>
                        </div>

                        {/* Rate & discount row */}
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                          <div>
                            <label className="sd-label">Silver rate (₹/g)</label>
                            <input
                              className="sd-input sd-tabular text-right"
                              inputMode="decimal"
                              placeholder="Blank = by weight"
                              value={line.silverRate}
                              onChange={(e) => updateLine(line.id, { silverRate: e.target.value })}
                            />
                          </div>
                          <div>
                            <label className="sd-label">Silver discount (₹)</label>
                            <input
                              className="sd-input sd-tabular text-right"
                              inputMode="decimal"
                              placeholder="0"
                              value={line.silverDiscount}
                              onChange={(e) => updateLine(line.id, { silverDiscount: e.target.value })}
                            />
                          </div>
                          <div>
                            <label className="sd-label">Making rate (₹/g)</label>
                            <input
                              className="sd-input sd-tabular text-right"
                              inputMode="decimal"
                              placeholder="0"
                              value={line.makingRate}
                              onChange={(e) => updateLine(line.id, { makingRate: e.target.value })}
                            />
                          </div>
                          <div>
                            <label className="sd-label">Making discount (₹)</label>
                            <input
                              className="sd-input sd-tabular text-right"
                              inputMode="decimal"
                              placeholder="0"
                              value={line.makingDiscount}
                              onChange={(e) => updateLine(line.id, { makingDiscount: e.target.value })}
                            />
                          </div>
                        </div>

                        <div className="flex flex-wrap justify-between gap-3 px-3.5 py-2.5 rounded-lg bg-[#f6f8fc] border border-[#edf1f7] text-[13px] sd-tabular">
                          <span>Silver: <strong className="text-[#141e35]">{formatINR(computedLine?.silverAmountPaise || '0')}</strong></span>
                          <span>Making: <strong className="text-[#141e35]">{formatINR(computedLine?.makingAmountPaise || '0')}</strong></span>
                          <span>Line total: <strong className="text-[#141e35]">{formatINR(computedLine?.lineTotalPaise || '0')}</strong></span>
                        </div>
                      </>
                    ) : (
                      <div className="space-y-3">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                          <div>
                            <label className="sd-label">Price per piece (₹) <span className="text-[#c82034]">*</span></label>
                            <input
                              className="sd-input sd-tabular text-right"
                              inputMode="decimal"
                              placeholder="0"
                              value={line.unitPrice}
                              onChange={(e) => updateLine(line.id, { unitPrice: e.target.value })}
                            />
                          </div>
                          <div>
                            <label className="sd-label">Line total</label>
                            <div className="h-[41px] px-3 rounded-lg bg-[#f6f8fc] border border-[#e3e8f0] flex items-center justify-end font-semibold text-[#141e35] sd-tabular">
                              {formatINR(computedLine?.lineTotalPaise || '0')}
                            </div>
                          </div>
                        </div>

                        {!isInward && avail && avail.lots.some((lt) => lt.originallyWeighed) && (
                          <div className="rounded-xl bg-[#f8fafd] border border-[#e3e8f0] p-3 space-y-2.5">
                            <div className="text-[12.5px] font-semibold text-[#141e35]">
                              Stock weight tracking (optional when multiple weighed lots exist)
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                              <div>
                                <label className="text-[11.5px] text-[#68758b] block mb-1">Source lot</label>
                                <select
                                  className="sd-input !min-h-[36px] !text-[13px]"
                                  value={line.physicalLotId || ''}
                                  onChange={(e) => {
                                    const lotId = e.target.value || null;
                                    const chosen = avail.lots.find((lt) => lt.lotId === lotId);
                                    const qtyNum = Number(line.qty) || 1;
                                    const exactFinal = chosen && chosen.qtyRemaining === qtyNum;
                                    updateLine(line.id, {
                                      physicalLotId: lotId,
                                      confirmActualGrams: exactFinal ? mgToString(BigInt(chosen.actualMgRemaining)) : line.confirmActualGrams || '',
                                      confirmFineGrams: exactFinal ? mgToString(BigInt(chosen.fineMgRemaining)) : line.confirmFineGrams || '',
                                    });
                                  }}
                                >
                                  <option value="">Auto (FIFO / residual)</option>
                                  {avail.lots.filter((lt) => lt.originallyWeighed).map((lt) => (
                                    <option key={lt.lotId} value={lt.lotId}>
                                      {lt.sourceRef} · {lt.qtyRemaining} pcs · {formatGrams(lt.actualMgRemaining)}
                                    </option>
                                  ))}
                                </select>
                              </div>
                              <div>
                                <label className="text-[11.5px] text-[#68758b] block mb-1">Measured actual (g)</label>
                                <input
                                  className="sd-input !min-h-[36px] !text-[13px] sd-tabular text-right"
                                  inputMode="decimal"
                                  placeholder="Auto for last piece"
                                  value={line.confirmActualGrams || ''}
                                  onChange={(e) => updateLine(line.id, { confirmActualGrams: e.target.value })}
                                />
                              </div>
                              <div>
                                <label className="text-[11.5px] text-[#68758b] block mb-1">Measured fine (g)</label>
                                <input
                                  className="sd-input !min-h-[36px] !text-[13px] sd-tabular text-right"
                                  inputMode="decimal"
                                  placeholder="Auto for last piece"
                                  value={line.confirmFineGrams || ''}
                                  onChange={(e) => updateLine(line.id, { confirmFineGrams: e.target.value })}
                                />
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}

              <button
                type="button"
                onClick={() => setLines((prev) => [...prev, newLine()])}
                className="sd-btn sd-btn-secondary w-full border-dashed"
              >
                <Plus size={16} />
                <span>Add another item</span>
              </button>

              {lines.length >= 2 && (
                <div className="sd-card overflow-hidden">
                  <div className="px-5 py-3 border-b border-[#e3e8f0] text-[14px] font-semibold text-[#141e35]">
                    Items on this bill
                  </div>
                  <div className="sd-table-wrap">
                    <table className="sd-table">
                      <thead>
                        <tr>
                          <th>Item</th>
                          <th style={{ textAlign: 'right' }}>Qty</th>
                          <th style={{ textAlign: 'right' }}>Fine silver</th>
                          <th style={{ textAlign: 'right' }}>Making charges</th>
                          <th style={{ textAlign: 'right' }}>Amount</th>
                        </tr>
                      </thead>
                      <tbody>
                        {invoiceCalc.lines.map((cl) => (
                          <tr key={cl.id}>
                            <td className="font-medium text-[#141e35]">{cl.itemName || cl.categorySnapshot || cl.itemCode || '—'}</td>
                            <td className="text-right sd-tabular">{cl.qty}</td>
                            <td className="text-right sd-tabular">{cl.billingMethod === 'By weight' ? formatGrams(cl.fineMg) : '—'}</td>
                            <td className="text-right sd-tabular">
                              {cl.billingMethod === 'By weight' && toBigInt(cl.makingRateScaled) > 0n
                                ? formatRatePerGram(cl.makingRateScaled)
                                : '—'}
                            </td>
                            <td className="text-right sd-tabular font-semibold text-[#141e35]">{formatINR(cl.lineTotalPaise)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          )}

          {/* TAB 2: Advance */}
          {currentTab === advTabLabel && (
            <div className="sd-card p-[22px] space-y-4">
              <div className="flex flex-wrap gap-2">
                {([
                  ['silver_metal', 'Silver metal'],
                  ['making_charges', 'Making charges'],
                ] as const).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setAdvKind(val)}
                    className={`sd-btn ${advKind === val ? 'bg-[#eaf1ff] text-[#215df3] border border-[#b9d0ff]' : 'sd-btn-secondary'}`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {advKind === 'silver_metal' ? (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                  <div>
                    <label className="sd-label">Gross weight (g) <span className="text-[#c82034]">*</span></label>
                    <input className="sd-input sd-tabular text-right" inputMode="decimal" value={advGross} onChange={(e) => setAdvGross(e.target.value)} placeholder="0.000" />
                  </div>
                  <div>
                    <label className="sd-label">Purity / touch (%)</label>
                    <input className="sd-input sd-tabular text-right" inputMode="decimal" value={advPurity} onChange={(e) => setAdvPurity(e.target.value)} />
                  </div>
                  <div>
                    <label className="sd-label">Fine silver</label>
                    <input className="sd-input sd-tabular text-right" readOnly value={formatGrams(advFinePreviewMg)} />
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label className="sd-label">{isInward ? 'Amount received (₹)' : 'Amount transferred (₹)'} <span className="text-[#c82034]">*</span></label>
                    <input className="sd-input sd-tabular text-right" inputMode="decimal" value={advAmount} onChange={(e) => setAdvAmount(e.target.value)} placeholder="0" />
                  </div>
                  <div>
                    <label className="sd-label">Payment mode</label>
                    <select className="sd-input" value={advMode} onChange={(e) => setAdvMode(e.target.value as PaymentMode)}>
                      {PAYMENT_MODES.map((m) => <option key={m} value={m}>{m}</option>)}
                    </select>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 3: Payment / Settlement */}
          {currentTab === 'Payment' && (
            <div className="sd-card p-[22px] space-y-5">
              <div className="flex flex-wrap gap-2">
                {([
                  ['physical_silver', 'Physical silver'],
                  ['cash_against_silver', 'Cash against silver'],
                ] as const).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setSettlementMethod(val)}
                    className={`sd-btn ${settlementMethod === val ? 'bg-[#eaf1ff] text-[#215df3] border border-[#b9d0ff]' : 'sd-btn-secondary'}`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {settlementMethod === 'physical_silver' ? (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="p-4 rounded-xl bg-[#f8fafd] border border-[#e3e8f0] space-y-3">
                    <h3 className="text-[14px] font-semibold text-[#141e35]">
                      {isInward ? 'Physical silver received' : 'Physical silver given'}
                    </h3>
                    <div>
                      <label className="sd-label">Gross weight (g)</label>
                      <input className="sd-input sd-tabular text-right" inputMode="decimal" value={physGross} onChange={(e) => setPhysGross(e.target.value)} placeholder="0.000" />
                    </div>
                    <div>
                      <label className="sd-label">Purity / touch (%)</label>
                      <input className="sd-input sd-tabular text-right" inputMode="decimal" value={physPurity} onChange={(e) => setPhysPurity(e.target.value)} />
                    </div>
                    <div>
                      <label className="sd-label">Fine silver</label>
                      <input className="sd-input sd-tabular text-right" readOnly value={formatGrams(physFinePreviewMg)} />
                    </div>
                  </div>
                  <div className="p-4 rounded-xl bg-[#f8fafd] border border-[#e3e8f0] space-y-3">
                    <h3 className="text-[14px] font-semibold text-[#141e35]">
                      {isInward ? 'Cash received' : 'Cash transferred'}
                    </h3>
                    <div>
                      <label className="sd-label">Making charges (₹)</label>
                      <input className="sd-input sd-tabular text-right" inputMode="decimal" value={physMaking} onChange={(e) => setPhysMaking(e.target.value)} placeholder="0" />
                    </div>
                    <div>
                      <label className="sd-label">Courier charges (₹)</label>
                      <input className="sd-input sd-tabular text-right" inputMode="decimal" value={physCourier} onChange={(e) => setPhysCourier(e.target.value)} placeholder="0" />
                    </div>
                    <div>
                      <label className="sd-label">Payment mode</label>
                      <select className="sd-input" value={payMode} onChange={(e) => setPayMode(e.target.value as PaymentMode)}>
                        {PAYMENT_MODES.map((m) => <option key={m} value={m}>{m}</option>)}
                      </select>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div>
                      <label className="sd-label">{isInward ? 'Amount received (₹)' : 'Amount transferred (₹)'} <span className="text-[#c82034]">*</span></label>
                      <input className="sd-input sd-tabular text-right" inputMode="decimal" value={cashTotal} onChange={(e) => setCashTotal(e.target.value)} placeholder="0" />
                    </div>
                    <div>
                      <label className="sd-label">Payment mode</label>
                      <select className="sd-input" value={payMode} onChange={(e) => setPayMode(e.target.value as PaymentMode)}>
                        {PAYMENT_MODES.map((m) => <option key={m} value={m}>{m}</option>)}
                      </select>
                    </div>
                  </div>

                  {/* Conditional priced-silver selector (prevents double rate cut!) */}
                  {(partyPricedInvoices.length > 0 || (currentPartyBalance && toBigInt(currentPartyBalance.silverAmountPaise) !== 0n)) && (
                    <div className="p-3.5 rounded-xl bg-[#eef3fc] border border-[#cad9fa] space-y-2.5">
                      <div className="text-[13px] font-semibold text-[#141e35]">Settle already-priced silver (no new rate cut)</div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="sd-label">Linked invoice (optional)</label>
                          <select className="sd-input" value={linkedInvoiceId} onChange={(e) => setLinkedInvoiceId(e.target.value)}>
                            <option value="">Oldest open priced balance</option>
                            {partyPricedInvoices.map((inv) => (
                              <option key={inv.id} value={inv.id}>
                                {inv.reference} · {formatINR(inv.silverAmountPaise)}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="sd-label">Priced silver (₹)</label>
                          <input className="sd-input sd-tabular text-right" inputMode="decimal" value={cashPricedSilver} onChange={(e) => setCashPricedSilver(e.target.value)} placeholder="0" />
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="p-4 rounded-xl bg-[#f8fafd] border border-[#e3e8f0] space-y-3">
                    <h3 className="text-[14px] font-semibold text-[#141e35]">Silver rate cut</h3>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="sd-label">Silver amount (₹)</label>
                        <input className="sd-input sd-tabular text-right" inputMode="decimal" value={cashRateCutAmt} onChange={(e) => setCashRateCutAmt(e.target.value)} placeholder="0" />
                      </div>
                      <div>
                        <label className="sd-label">Rate per gram (₹/g)</label>
                        <input className="sd-input sd-tabular text-right" inputMode="decimal" value={cashRatePerGram} onChange={(e) => setCashRatePerGram(e.target.value)} placeholder="0" />
                      </div>
                      <div>
                        <label className="sd-label">Silver weight (fine)</label>
                        <input className="sd-input sd-tabular text-right" readOnly value={formatGrams(cashSplitPreview.rateCutWeightMg)} />
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="sd-label">Making charges (₹)</label>
                      <input className="sd-input sd-tabular text-right" inputMode="decimal" value={cashMaking} onChange={(e) => setCashMaking(e.target.value)} placeholder="0" />
                    </div>
                    <div>
                      <label className="sd-label">Per-piece amount (₹)</label>
                      <input className="sd-input sd-tabular text-right" inputMode="decimal" value={cashPiece} onChange={(e) => setCashPiece(e.target.value)} placeholder="0" />
                    </div>
                    <div>
                      <label className="sd-label">Courier charges (₹)</label>
                      <input className="sd-input sd-tabular text-right" inputMode="decimal" value={cashCourier} onChange={(e) => setCashCourier(e.target.value)} placeholder="0" />
                    </div>
                  </div>

                  {/* Difference check bar */}
                  <div
                    className={`rounded-lg px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[13px] font-medium sd-tabular border ${
                      cashSplitPreview.diffPaise === 0n && cashSplitPreview.totalPaise > 0n
                        ? 'bg-[#e4f8ee] border-[#b9ecd2] text-[#00754f]'
                        : 'bg-[#f8fafd] border-[#e3e8f0] text-[#455269]'
                    }`}
                  >
                    <span>Split total: {formatINR(cashSplitPreview.splitSumPaise)}</span>
                    <span>
                      Difference: <strong className={cashSplitPreview.diffPaise !== 0n ? 'text-[#c82034]' : ''}>{formatINR(cashSplitPreview.diffPaise)}</strong>
                    </span>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Remarks */}
          <div className="sd-card p-[22px]">
            <label className="sd-label">Remarks / Transaction ID (max 300 chars)</label>
            <textarea
              className="sd-input py-2.5 min-h-[70px]"
              maxLength={300}
              value={remarks}
              onChange={(e) => setRemarks(e.target.value)}
              placeholder="Optional reference, note, or transaction ID"
            />
          </div>
        </div>

        {/* Sticky right summary card */}
        <aside className="sd-card overflow-hidden min-[781px]:sticky min-[781px]:top-[92px]">
          <div className="px-5 py-3.5 border-b border-[#e3e8f0]">
            <h2 className="text-[16px] font-semibold text-[#141e35]">
              {currentTab === 'Jewellery / Bullion'
                ? 'Invoice summary'
                : currentTab === advTabLabel
                ? 'Advance summary'
                : 'Payment summary'}
            </h2>
            <p className="text-[12px] text-[#68758b] mt-0.5">
              {formatBusinessDate(businessDate)} · {location}
            </p>
          </div>

          {currentTab === 'Jewellery / Bullion' ? (
            <>
              <div className="p-5 space-y-2 text-[13.5px] sd-tabular">
                <div className="flex justify-between text-[#68758b]">
                  <span>Lines / pieces</span>
                  <span className="font-medium text-[#141e35]">{lines.length} lines · {invoiceCalc.totalQty} pcs</span>
                </div>
                <div className="flex justify-between"><span className="text-[#68758b]">Gross weight</span><span className="font-medium text-[#141e35]">{formatGrams(invoiceCalc.grossMg)}</span></div>
                <div className="flex justify-between"><span className="text-[#68758b]">Packet weight</span><span className="font-medium text-[#141e35]">{formatGrams(invoiceCalc.packetTotalMg)}</span></div>
                <div className="flex justify-between"><span className="text-[#68758b]">Fine silver</span><span className="font-medium text-[#141e35]">{formatGrams(invoiceCalc.fineMg)}</span></div>
                <div className="border-t border-[#edf1f7] my-2" />
                <div className="flex justify-between"><span className="text-[#68758b]">Silver amount</span><span className="font-medium text-[#141e35]">{formatINR(invoiceCalc.silverAmountPaise)}</span></div>
                <div className="flex justify-between"><span className="text-[#68758b]">Making charges</span><span className="font-medium text-[#141e35]">{formatINR(invoiceCalc.makingChargesPaise)}</span></div>
                <div className="flex justify-between"><span className="text-[#68758b]">Per-piece amount</span><span className="font-medium text-[#141e35]">{formatINR(invoiceCalc.pieceAmountPaise)}</span></div>
              </div>

              {invoiceCalc.showMixedUnpriced && (
                <div className="mx-4 mb-3 rounded-lg border border-[#c82034] bg-[#ffedf0] px-3 py-2 text-[12px] font-semibold text-[#c82034] sd-tabular">
                  Silver billed by weight: {formatGrams(invoiceCalc.unpricedActualMg)} actual · {formatGrams(invoiceCalc.unpricedFineMg)} fine
                </div>
              )}

              <div className="border-t border-[#e3e8f0] divide-y divide-[#e3e8f0]">
                <div
                  className="px-5 py-3 flex items-center justify-between"
                  style={{
                    background: invoiceCalc.weightHighlight === 'red' ? '#ffedf0' : '#f6f8fb',
                  }}
                >
                  <span className="text-[12.5px] font-medium" style={{ color: invoiceCalc.weightHighlight === 'red' ? '#c82034' : '#455269' }}>
                    Total silver weight
                  </span>
                  <span className="text-[17px] font-bold sd-tabular" style={{ color: invoiceCalc.weightHighlight === 'red' ? '#c82034' : '#141e35' }}>
                    {formatGrams(invoiceCalc.totalActualMg)}
                  </span>
                </div>
                <div className="px-5 py-3 flex items-center justify-between bg-[#ffedf0]">
                  <span className="text-[12.5px] font-medium text-[#c82034]">Total amount</span>
                  <span className="text-[19px] font-bold sd-tabular text-[#c82034]">
                    {formatINR(invoiceCalc.totalAmountPaise)}
                  </span>
                </div>
              </div>
            </>
          ) : (
            <div className="p-5 space-y-2 text-[13.5px] sd-tabular">
              {currentTab === advTabLabel ? (
                advKind === 'silver_metal' ? (
                  <div className="flex justify-between"><span className="text-[#68758b]">Fine silver</span><strong className="text-[#141e35]">{formatGrams(advFinePreviewMg)}</strong></div>
                ) : (
                  <div className="flex justify-between">
                    <span className="text-[#68758b]">{isInward ? 'Cash in' : 'Cash out'}</span>
                    <strong className="text-[#141e35]">
                      {formatINR((parseRupeesToPaise(advAmount, { allowEmpty: true }).value) || 0n)}
                    </strong>
                  </div>
                )
              ) : settlementMethod === 'physical_silver' ? (
                <>
                  <div className="flex justify-between"><span className="text-[#68758b]">Fine silver</span><strong className="text-[#141e35]">{formatGrams(physFinePreviewMg)}</strong></div>
                  <div className="flex justify-between">
                    <span className="text-[#68758b]">{isInward ? 'Cash in' : 'Cash out'}</span>
                    <strong className="text-[#141e35]">
                      {formatINR(
                        ((parseRupeesToPaise(physMaking, { allowEmpty: true }).value) || 0n) +
                        ((parseRupeesToPaise(physPiece, { allowEmpty: true }).value) || 0n) +
                        ((parseRupeesToPaise(physCourier, { allowEmpty: true }).value) || 0n)
                      )}
                    </strong>
                  </div>
                </>
              ) : (
                <>
                  <div className="flex justify-between"><span className="text-[#68758b]">Rate cut weight</span><strong className="text-[#141e35]">{formatGrams(cashSplitPreview.rateCutWeightMg)}</strong></div>
                  <div className="flex justify-between"><span className="text-[#68758b]">Priced silver (₹)</span><strong className="text-[#141e35]">{formatINR(cashSplitPreview.pricedPaise)}</strong></div>
                  <div className="flex justify-between"><span className="text-[#68758b]">Making</span><strong className="text-[#141e35]">{formatINR(cashSplitPreview.makingPaise)}</strong></div>
                  <div className="flex justify-between"><span className="text-[#68758b]">Courier</span><strong className="text-[#141e35]">{formatINR(cashSplitPreview.courierPaise)}</strong></div>
                  <div className="flex justify-between border-t border-[#edf1f7] pt-2"><span className="text-[#68758b]">{isInward ? 'Cash in' : 'Cash out'}</span><strong className="text-[#141e35]">{formatINR(cashSplitPreview.totalPaise)}</strong></div>
                </>
              )}
            </div>
          )}

          {afterEntry && (
            <div className="px-5 py-3.5 bg-[#fafbfd] border-t border-[#e3e8f0] text-[12.5px] space-y-1 sd-tabular">
              <div className="font-semibold text-[#141e35] mb-1">After entry ({location})</div>
              <div className="flex justify-between"><span className="text-[#68758b]">Fine silver</span><span className="font-medium text-[#141e35]">{formatGrams(afterEntry.fine)}</span></div>
              {afterEntry.silverAmt !== 0n && (
                <div className="flex justify-between"><span className="text-[#68758b]">Silver amount</span><span className="font-medium text-[#141e35]">{formatINR(afterEntry.silverAmt)}</span></div>
              )}
              <div className="flex justify-between"><span className="text-[#68758b]">Making</span><span className="font-medium text-[#141e35]">{formatINR(afterEntry.making)}</span></div>
              {afterEntry.piece !== 0n && (
                <div className="flex justify-between"><span className="text-[#68758b]">Per piece</span><span className="font-medium text-[#141e35]">{formatINR(afterEntry.piece)}</span></div>
              )}
            </div>
          )}

          <div className="p-4 border-t border-[#e3e8f0] space-y-2.5">
            <button type="button" onClick={handleSave} disabled={saving} className="sd-btn sd-btn-primary w-full">
              {saving
                ? 'Saving…'
                : currentTab === 'Jewellery / Bullion'
                ? 'Save invoice'
                : currentTab === advTabLabel
                ? 'Save advance'
                : 'Save payment'}
            </button>
            {confirmClear ? (
              <div className="rounded-lg border border-[#f5c2c9] bg-[#fff5f6] p-2.5 space-y-2 text-[12.5px]">
                <div className="text-[#be243b] font-medium">Discard unsaved entries in this form?</div>
                <div className="flex gap-2">
                  <button type="button" onClick={() => setConfirmClear(false)} className="sd-btn sd-btn-secondary !h-8 flex-1 !text-[12.5px]">Keep</button>
                  <button type="button" onClick={() => clearForm(true)} className="sd-btn sd-btn-danger !h-8 flex-1 !text-[12.5px]">Discard</button>
                </div>
              </div>
            ) : (
              <button type="button" onClick={() => clearForm(false)} className="sd-btn sd-btn-secondary w-full">
                Clear form
              </button>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}

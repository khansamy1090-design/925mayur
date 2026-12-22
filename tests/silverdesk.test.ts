import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeCashRegister,
  computeFinancialSummary,
  computeInvoiceDraft,
  computePartyBalance,
  computeRateCutReport,
  computeSilverRegister,
  computeStockSummary,
  getBucketStatus,
} from '../shared/accounting.ts';
import {
  BOTTOM_NAV_ITEMS,
  DEFAULT_PINNED_IDS,
  NAV_GROUPS,
  SHORTCUT_ACTIONS,
} from '../shared/constants.ts';
import {
  computeFineMg,
  computeRateCutFineMg,
  computeWeightAmountPaise,
  divRoundHalfUp,
  formatGrams,
  formatINR,
  parseRateToScaled,
} from '../shared/exact.ts';
import { SilverdeskWorkspace } from '../server/store.ts';

test('Test A: Start empty, exact 12 default widgets, 25 actions, 23 nav items, shortcut validation', async () => {
  const ws = new SilverdeskWorkspace('local_preview');
  const owner = ws.getOwner();
  assert.equal(ws.customers.length, 0);
  assert.equal(ws.staff.length, 0);
  assert.equal(ws.items.length, 0);
  assert.equal(ws.packets.length, 0);
  assert.equal(ws.transactions.length, 0);
  assert.equal(ws.auditEvents.length, 0);

  assert.equal(SHORTCUT_ACTIONS.length, 25);
  assert.equal(DEFAULT_PINNED_IDS.length, 12);

  // Count all named navigation items including the two flyout parents (Reports, Settings) and children
  const allNav = [
    ...NAV_GROUPS.flatMap((g) => g.items),
    ...BOTTOM_NAV_ITEMS,
  ];
  const totalNamed = allNav.reduce((acc, item) => acc + 1 + (item.children?.length || 0), 0);
  assert.equal(totalNamed, 23);

  // Reject Ctrl+K and duplicate shortcuts
  await assert.rejects(() => ws.savePreferences(owner, { shortcutKeys: { 'new-sale': 'Ctrl+K' } }));
  await assert.rejects(() => ws.savePreferences(owner, { shortcutKeys: { 'new-sale': 'Alt+S', 'new-inward': 'Alt+S' } }));

  // Persist unpinning & restoring
  await ws.savePreferences(owner, { pinnedShortcutIds: [] });
  assert.equal(ws.getPreferences(owner.id).pinnedShortcutIds.length, 0);
  await ws.savePreferences(owner, { pinnedShortcutIds: [...DEFAULT_PINNED_IDS] });
  assert.equal(ws.getPreferences(owner.id).pinnedShortcutIds.length, 12);
});

test('Test B: Three-line invoice unpriced -> priced ₹85/g -> cleared', async () => {
  const ws = new SilverdeskWorkspace('local_preview');
  const owner = ws.getOwner();
  const stud = await ws.saveItem(owner, { name: 'Stud', code: 'STUD', category: 'Stud', defaultBillingMethod: 'By weight' });
  const bracelet = await ws.saveItem(owner, { name: 'Bracelet', code: 'BRC', category: 'Bracelet', defaultBillingMethod: 'Per piece' });
  const earrings = await ws.saveItem(owner, { name: 'Earrings', code: 'EAR', category: 'Earrings', defaultBillingMethod: 'By weight' });

  const makeLines = (silverRate: string) => [
    {
      id: 'l1', itemCode: stud.code, qty: '1', billingMethod: 'By weight' as const,
      grossGrams: '100.000', purity: '100', silverRate, silverDiscount: '', makingRate: '50', makingDiscount: '', unitPrice: '',
      packets: [
        { id: 'p1', presetId: null, weightEach: '0.180', count: '100' },
        { id: 'p2', presetId: null, weightEach: '0.210', count: '100' },
      ],
    },
    {
      id: 'l2', itemCode: bracelet.code, qty: '20', billingMethod: 'Per piece' as const,
      grossGrams: '', purity: '', silverRate: '', silverDiscount: '', makingRate: '', makingDiscount: '', unitPrice: '1000',
      packets: [],
    },
    {
      id: 'l3', itemCode: earrings.code, qty: '15', billingMethod: 'By weight' as const,
      grossGrams: '77.000', purity: '100', silverRate, silverDiscount: '', makingRate: '50', makingDiscount: '', unitPrice: '',
      packets: [{ id: 'p3', presetId: null, weightEach: '0.330', count: '15' }],
    },
  ];

  // Unpriced
  const unpriced = computeInvoiceDraft(makeLines(''), ws.items, ws.packets);
  assert.equal(unpriced.valid, true);
  assert.equal(formatGrams(unpriced.grossMg), '177.000 g');
  assert.equal(formatGrams(unpriced.packetTotalMg), '43.950 g');
  assert.equal(formatGrams(unpriced.totalActualMg), '133.050 g');
  assert.equal(formatGrams(unpriced.fineMg), '133.050 g');
  assert.equal(formatINR(unpriced.silverAmountPaise), '₹0');
  assert.equal(formatINR(unpriced.makingChargesPaise), '₹6,652.50');
  assert.equal(formatINR(unpriced.pieceAmountPaise), '₹20,000');
  assert.equal(formatINR(unpriced.totalAmountPaise), '₹26,652.50');
  assert.equal(unpriced.weightHighlight, 'red');

  // Priced at ₹85/g
  const priced = computeInvoiceDraft(makeLines('85'), ws.items, ws.packets);
  assert.equal(priced.valid, true);
  assert.equal(formatGrams(priced.totalActualMg), '133.050 g');
  assert.equal(formatINR(priced.silverAmountPaise), '₹11,309.25');
  assert.equal(formatINR(priced.totalAmountPaise), '₹37,961.75');
  assert.equal(priced.weightHighlight, 'neutral');
});

test('Test C: Exact half-up rounding, discounts, and 1.000–11.000g sweep across 6 rates', () => {
  // 1.003 g × ₹125/g = ₹125.375 -> ₹125.38
  assert.equal(formatINR(computeWeightAmountPaise(1003n, parseRateToScaled('125').value)), '₹125.38');
  // 2.300 g × 92.5% = 2.1275 g -> 2.128 g
  assert.equal(formatGrams(computeFineMg(2300n, 92500n)), '2.128 g');
  // ₹1,000.02 ÷ ₹120/g = 8.3335 g -> 8.334 g
  assert.equal(formatGrams(computeRateCutFineMg(100002n, parseRateToScaled('120').value)), '8.334 g');

  // Discount test: 10.000g actual at 92.5%, rate ₹100 - ₹25, making ₹30/g - ₹10
  const fine = computeFineMg(10000n, 92500n);
  const metal = computeWeightAmountPaise(10000n, parseRateToScaled('100').value) - 2500n;
  const making = computeWeightAmountPaise(10000n, parseRateToScaled('30').value) - 1000n;
  assert.equal(formatGrams(fine), '9.250 g');
  assert.equal(formatINR(metal), '₹975');
  assert.equal(formatINR(making), '₹290');
  assert.equal(formatINR(metal + making), '₹1,265');

  // Full sweep: 1.000 to 11.000 g every 0.001 g × 6 rates = 60,006 checks!
  const rates = ['50', '77.25', '85', '99.95', '100', '125'];
  for (const rStr of rates) {
    const rScaled = parseRateToScaled(rStr).value;
    // Reference integer paise per mg numerator check (exact math)
    const rPaiseScaled100 = rScaled; // since 10^4 micro-rupees = 10^2 * paise
    for (let mg = 1000n; mg <= 11000n; mg += 1n) {
      const got = computeWeightAmountPaise(mg, rScaled);
      const expected = divRoundHalfUp(mg * rPaiseScaled100, 100000n);
      assert.equal(got, expected, `Mismatch at ${mg}mg @ ₹${rStr}`);
    }
  }
});

test('Test D: Priced silver payment leaves 0g due and mixed bill isolates open fine', async () => {
  const ws = new SilverdeskWorkspace('local_preview');
  const owner = ws.getOwner();
  const party = await ws.saveCustomer(owner, { name: 'Test Party' });
  const item = await ws.saveItem(owner, { name: 'Chain', code: 'CHN', category: 'Chain', defaultBillingMethod: 'By weight' });

  // Stock inward so sale succeeds
  await ws.postInvoice(owner, {
    idempotencyKey: 'd_in1', direction: 'inward', businessDate: '2026-12-01', partyId: party.id, location: 'Showroom',
    lines: [{ id: 'i1', itemCode: 'CHN', qty: '3', billingMethod: 'By weight', grossGrams: '240.000', purity: '92.5', silverRate: '', silverDiscount: '', makingRate: '', makingDiscount: '', unitPrice: '', packets: [] }],
  });

  const sup = await ws.saveCustomer(owner, { name: 'Buyer A' });
  const sale = await ws.postInvoice(owner, {
    idempotencyKey: 'd_sale1', direction: 'outward', businessDate: '2026-12-02', partyId: sup.id, location: 'Showroom',
    lines: [{ id: 's1', itemCode: 'CHN', qty: '1', billingMethod: 'By weight', grossGrams: '100.000', purity: '92.5', silverRate: '100', silverDiscount: '', makingRate: '', makingDiscount: '', unitPrice: '', packets: [] }],
  });
  assert.equal(formatINR(sale.totalAmountPaise), '₹10,000');
  assert.equal(formatGrams(sale.physicalFineOutMg), '92.500 g');

  // Pay linked ₹10,000 as priced silver (NO rate cut!)
  await ws.postSettlementPayment(owner, {
    idempotencyKey: 'd_pay1', direction: 'inward', settlementMethod: 'cash_against_silver', businessDate: '2026-12-02',
    partyId: sup.id, location: 'Showroom', paymentMode: 'UPI', totalAmount: '10000', pricedSilverAmount: '10000', linkedInvoiceId: sale.id,
  });
  const bal = computePartyBalance(ws.transactions, sup.id, { asOfDate: '2026-12-02', locationScope: 'Showroom' });
  assert.equal(bal.fineMg, '0');
  assert.equal(bal.silverAmountPaise, '0');
  const rc = computeRateCutReport(ws.transactions, { fromDate: '2026-12-01', toDate: '2026-12-31', locationScope: 'All locations' });
  assert.equal(rc.rows.length, 0);

  // Mixed bill: 100g @ 92.5% ₹100/g + 40g @ 92.5% unpriced
  const buyerB = await ws.saveCustomer(owner, { name: 'Buyer B' });
  const mixed = await ws.postInvoice(owner, {
    idempotencyKey: 'd_mix', direction: 'outward', businessDate: '2026-12-03', partyId: buyerB.id, location: 'Showroom',
    lines: [
      { id: 'm1', itemCode: 'CHN', qty: '1', billingMethod: 'By weight', grossGrams: '100.000', purity: '92.5', silverRate: '100', silverDiscount: '', makingRate: '', makingDiscount: '', unitPrice: '', packets: [] },
      { id: 'm2', itemCode: 'CHN', qty: '1', billingMethod: 'By weight', grossGrams: '40.000', purity: '92.5', silverRate: '', silverDiscount: '', makingRate: '', makingDiscount: '', unitPrice: '', packets: [] },
    ],
  });
  assert.equal(formatGrams(mixed.totalActualMg), '140.000 g');
  assert.equal(formatGrams(mixed.unpricedActualMg), '40.000 g');
  assert.equal(formatGrams(mixed.unpricedFineMg), '37.000 g');
  assert.equal(formatINR(mixed.silverAmountPaise), '₹10,000');

  // Paying only ₹10,000 priced leaves exactly 37.000 g open fine!
  await ws.postSettlementPayment(owner, {
    idempotencyKey: 'd_mix_pay', direction: 'inward', settlementMethod: 'cash_against_silver', businessDate: '2026-12-03',
    partyId: buyerB.id, location: 'Showroom', paymentMode: 'Bank transfer', totalAmount: '10000', pricedSilverAmount: '10000', linkedInvoiceId: mixed.id,
  });
  const balB = computePartyBalance(ws.transactions, buyerB.id, { asOfDate: '2026-12-03', locationScope: 'Showroom' });
  assert.equal(balB.silverAmountPaise, '0');
  assert.equal(formatGrams(balB.fineMg), '37.000 g');
});

test('Test E: Genuine rate cut, ₹0.01 mismatch rejection, expense net cash, and ₹50 Advance paid', async () => {
  const ws = new SilverdeskWorkspace('local_preview');
  const owner = ws.getOwner();
  const c = await ws.saveCustomer(owner, { name: 'Party E' });
  const item = await ws.saveItem(owner, { name: 'Ring', code: 'RNG', category: 'Ring', defaultBillingMethod: 'By weight' });
  const sup = await ws.saveCustomer(owner, { name: 'Supplier E' });

  await ws.postInvoice(owner, {
    idempotencyKey: 'e_in', direction: 'inward', businessDate: '2026-12-01', partyId: sup.id, location: 'Showroom',
    lines: [{ id: '1', itemCode: 'RNG', qty: '1', billingMethod: 'By weight', grossGrams: '30.000', purity: '100', silverRate: '', silverDiscount: '', makingRate: '50', makingDiscount: '', unitPrice: '', packets: [] }],
  });

  await ws.postInvoice(owner, {
    idempotencyKey: 'e_sale', direction: 'outward', businessDate: '2026-12-02', partyId: c.id, location: 'Showroom',
    lines: [{ id: '1', itemCode: 'RNG', qty: '1', billingMethod: 'By weight', grossGrams: '30.000', purity: '100', silverRate: '', silverDiscount: '', makingRate: '50', makingDiscount: '', unitPrice: '', packets: [] }],
  });

  // Discrepancy of ₹0.01 MUST block saving
  await assert.rejects(() =>
    ws.postSettlementPayment(owner, {
      idempotencyKey: 'e_bad', direction: 'inward', settlementMethod: 'cash_against_silver', businessDate: '2026-12-02',
      partyId: c.id, location: 'Showroom', paymentMode: 'Cash', totalAmount: '4500.01', rateCutAmount: '3000', ratePerGram: '100', makingAmount: '1500',
    })
  );

  // Valid rate cut clears party with ZERO physical stock effect
  await ws.postSettlementPayment(owner, {
    idempotencyKey: 'e_ok', direction: 'inward', settlementMethod: 'cash_against_silver', businessDate: '2026-12-02',
    partyId: c.id, location: 'Showroom', paymentMode: 'Cash', totalAmount: '4500', rateCutAmount: '3000', ratePerGram: '100', makingAmount: '1500',
  });
  const balE = computePartyBalance(ws.transactions, c.id, { asOfDate: '2026-12-02', locationScope: 'Showroom' });
  assert.equal(balE.fineMg, '0');
  assert.equal(balE.makingPaise, '0');

  // Outgoing making overpayment: ₹3,100 against ₹3,050 payable -> ₹50 Advance paid
  const sup2 = await ws.saveCustomer(owner, { name: 'Karigar' });
  await ws.postInvoice(owner, {
    idempotencyKey: 'e_k1', direction: 'inward', businessDate: '2026-12-03', partyId: sup2.id, location: 'Warehouse',
    lines: [{ id: '1', itemCode: 'RNG', qty: '1', billingMethod: 'By weight', grossGrams: '61.000', purity: '100', silverRate: '', silverDiscount: '', makingRate: '50', makingDiscount: '', unitPrice: '', packets: [] }],
  });
  await ws.postDirectPayment(owner, {
    idempotencyKey: 'e_kp1', transactionType: 'making_transferred', businessDate: '2026-12-03',
    partyId: sup2.id, location: 'Warehouse', amount: '3100', paymentMode: 'Bank transfer',
  });
  const kBal = computePartyBalance(ws.transactions, sup2.id, { asOfDate: '2026-12-03', locationScope: 'Warehouse' });
  assert.equal(kBal.makingPaise, '5000'); // +₹50.00
  assert.equal(getBucketStatus(BigInt(kBal.makingPaise), BigInt(kBal.advanceReceivedMakingPaise), BigInt(kBal.advancePaidMakingPaise)), 'advance_paid');
});

test('Test F: Chronological backdated stock rejection, residual weight zeroing, racing sales, reversal', async () => {
  const ws = new SilverdeskWorkspace('local_preview');
  const owner = ws.getOwner();
  const sup = await ws.saveCustomer(owner, { name: 'Supplier F' });
  const buyer = await ws.saveCustomer(owner, { name: 'Buyer F' });
  await ws.saveItem(owner, { name: 'Payal', code: 'PYL', category: 'Payal', defaultBillingMethod: 'By weight' });

  // Day 1: buy 1 × 100g piece
  await ws.postInvoice(owner, {
    idempotencyKey: 'f_in', direction: 'inward', businessDate: '2026-12-01', partyId: sup.id, location: 'Showroom',
    lines: [{ id: '1', itemCode: 'PYL', qty: '1', billingMethod: 'By weight', grossGrams: '100.000', purity: '100', silverRate: '', silverDiscount: '', makingRate: '', makingDiscount: '', unitPrice: '', packets: [] }],
  });

  // Day 3: sell it
  await ws.postInvoice(owner, {
    idempotencyKey: 'f_s3', direction: 'outward', businessDate: '2026-12-03', partyId: buyer.id, location: 'Showroom',
    lines: [{ id: '1', itemCode: 'PYL', qty: '1', billingMethod: 'By weight', grossGrams: '100.000', purity: '100', silverRate: '', silverDiscount: '', makingRate: '', makingDiscount: '', unitPrice: '', packets: [] }],
  });

  // Day 2: backdated sale MUST be rejected before commit!
  await assert.rejects(() =>
    ws.postInvoice(owner, {
      idempotencyKey: 'f_s2', direction: 'outward', businessDate: '2026-12-02', partyId: buyer.id, location: 'Showroom',
      lines: [{ id: '1', itemCode: 'PYL', qty: '1', billingMethod: 'By weight', grossGrams: '100.000', purity: '100', silverRate: '', silverDiscount: '', makingRate: '', makingDiscount: '', unitPrice: '', packets: [] }],
    })
  );

  // Residual weight zeroing: buy 1 × 20g @ 92.5% by weight, sell last piece flat ₹3,000 -> 0 pcs, 0.000g actual, 0.000g fine!
  const item2 = await ws.saveItem(owner, { name: 'Pendant', code: 'PND', category: 'Pendant', defaultBillingMethod: 'By weight' });
  await ws.postInvoice(owner, {
    idempotencyKey: 'f_p_in', direction: 'inward', businessDate: '2026-12-04', partyId: sup.id, location: 'Warehouse',
    lines: [{ id: '1', itemCode: 'PND', qty: '1', billingMethod: 'By weight', grossGrams: '20.000', purity: '92.5', silverRate: '', silverDiscount: '', makingRate: '', makingDiscount: '', unitPrice: '', packets: [] }],
  });
  // Two racing sales of the last piece simultaneously: exactly ONE must succeed!
  const race = await Promise.allSettled([
    ws.postInvoice(owner, {
      idempotencyKey: 'f_race_1', direction: 'outward', businessDate: '2026-12-05', partyId: buyer.id, location: 'Warehouse',
      lines: [{ id: '1', itemCode: 'PND', qty: '1', billingMethod: 'Per piece', grossGrams: '', purity: '', silverRate: '', silverDiscount: '', makingRate: '', makingDiscount: '', unitPrice: '3000', packets: [] }],
    }),
    ws.postInvoice(owner, {
      idempotencyKey: 'f_race_2', direction: 'outward', businessDate: '2026-12-05', partyId: buyer.id, location: 'Warehouse',
      lines: [{ id: '1', itemCode: 'PND', qty: '1', billingMethod: 'Per piece', grossGrams: '', purity: '', silverRate: '', silverDiscount: '', makingRate: '', makingDiscount: '', unitPrice: '3000', packets: [] }],
    }),
  ]);
  const wins = race.filter((r) => r.status === 'fulfilled');
  const losses = race.filter((r) => r.status === 'rejected');
  assert.equal(wins.length, 1);
  assert.equal(losses.length, 1);

  const stockAfter = computeStockSummary(ws.transactions, ws.items, { asOfDate: '2026-12-05', locationScope: 'Warehouse' });
  const pnd = stockAfter.find((s) => s.itemId === item2.id)!;
  assert.equal(pnd.qty, 0);
  assert.equal(pnd.actualMg, '0');
  assert.equal(pnd.fineMg, '0');
});

test('Test G: Four simultaneous expenses + idempotency replay & changed payload rejection', async () => {
  const ws = new SilverdeskWorkspace('local_preview');
  const owner = ws.getOwner();
  const amounts = ['100', '200', '300', '400'];
  const saved = await Promise.all(
    amounts.map((amt, i) =>
      ws.postExpense(owner, {
        idempotencyKey: `g_exp_${i}`,
        businessDate: '2026-12-10',
        location: 'Showroom',
        amount: amt,
        paymentMode: 'Cash',
        reason: `Expense ${amt}`,
      })
    )
  );
  const refs = new Set(saved.map((t) => t.reference));
  assert.equal(refs.size, 4);
  const totalPaise = saved.reduce((acc, t) => acc + BigInt(t.totalAmountPaise), 0n);
  assert.equal(formatINR(totalPaise), '₹1,000');

  // Replay identical idempotency key returns original reference
  const replay = await ws.postExpense(owner, {
    idempotencyKey: 'g_exp_0',
    businessDate: '2026-12-10',
    location: 'Showroom',
    amount: '100',
    paymentMode: 'Cash',
    reason: 'Expense 100',
  });
  assert.equal(replay.reference, saved[0].reference);
  assert.equal(ws.transactions.length, 4);

  // Changed payload with same idempotency key MUST be rejected
  await assert.rejects(() =>
    ws.postExpense(owner, {
      idempotencyKey: 'g_exp_0',
      businessDate: '2026-12-10',
      location: 'Showroom',
      amount: '999',
      paymentMode: 'Cash',
      reason: 'Tampered',
    })
  );
});

test('Test H: Reversing a posted sale restores stock, FIFO lots, party balance, and registers; purchase reversal blocked by sale', async () => {
  const ws = new SilverdeskWorkspace('local_preview');
  const owner = ws.getOwner();
  const sup = await ws.saveCustomer(owner, { name: 'Supplier H' });
  const buyer = await ws.saveCustomer(owner, { name: 'Buyer H' });
  const item = await ws.saveItem(owner, { name: 'Bangle', code: 'BGL', category: 'Bangle', defaultBillingMethod: 'By weight' });

  const pur = await ws.postInvoice(owner, {
    idempotencyKey: 'h_in1', direction: 'inward', businessDate: '2026-12-01', partyId: sup.id, location: 'Showroom',
    lines: [{ id: 'p1', itemCode: 'BGL', qty: '2', billingMethod: 'By weight', grossGrams: '100.000', purity: '92.5', silverRate: '', silverDiscount: '', makingRate: '40', makingDiscount: '', unitPrice: '', packets: [] }],
  });

  const sale = await ws.postInvoice(owner, {
    idempotencyKey: 'h_s1', direction: 'outward', businessDate: '2026-12-02', partyId: buyer.id, location: 'Showroom',
    lines: [{ id: 's1', itemCode: 'BGL', qty: '1', billingMethod: 'By weight', grossGrams: '45.000', purity: '92.5', silverRate: '100', silverDiscount: '', makingRate: '50', makingDiscount: '', unitPrice: '', packets: [] }],
  });

  // Cannot reverse purchase while downstream sale leaves insufficient stock
  await assert.rejects(() => ws.reverseTransaction(owner, pur.id, 'Entered wrong'));

  // Stock before reversing sale should show 1 pc, 55.000g actual, 1 open lot
  const midStock = computeStockSummary(ws.transactions, ws.items, { asOfDate: '2026-12-02', locationScope: 'Showroom' });
  const midBgl = midStock.find((s) => s.itemId === item.id)!;
  assert.equal(midBgl.qty, 1);
  assert.equal(formatGrams(midBgl.actualMg), '55.000 g');
  assert.equal(midBgl.lots.length, 1);
  assert.equal(midBgl.lots[0].qtyRemaining, 1);

  // Reverse the sale
  const revSale = await ws.reverseTransaction(owner, sale.id, 'Returned undamaged');
  assert.equal(revSale.isReversal, true);
  assert.equal(revSale.reversalOfTxId, sale.id);

  // Duplicate reversal and reversing a reversal MUST be rejected
  await assert.rejects(() => ws.reverseTransaction(owner, sale.id, 'Again'));
  await assert.rejects(() => ws.reverseTransaction(owner, revSale.id, 'Meta reversal'));

  // Stock and FIFO lot MUST be fully restored to 2 pcs / 100.000g / 92.500g fine
  const afterStock = computeStockSummary(ws.transactions, ws.items, { asOfDate: '2026-12-02', locationScope: 'Showroom' });
  const afterBgl = afterStock.find((s) => s.itemId === item.id)!;
  assert.equal(afterBgl.qty, 2);
  assert.equal(formatGrams(afterBgl.actualMg), '100.000 g');
  assert.equal(formatGrams(afterBgl.fineMg), '92.500 g');
  assert.equal(afterBgl.lots.length, 1);
  assert.equal(afterBgl.lots[0].qtyRemaining, 2);
  assert.equal(formatGrams(afterBgl.lots[0].actualMgRemaining), '100.000 g');
  assert.equal(formatGrams(afterBgl.lots[0].fineMgRemaining), '92.500 g');

  // Party balance & financial summary net out sale cleanly
  const buyerBal = computePartyBalance(ws.transactions, buyer.id, { asOfDate: '2026-12-02', locationScope: 'Showroom' });
  assert.equal(buyerBal.fineMg, '0');
  assert.equal(buyerBal.silverAmountPaise, '0');
  assert.equal(buyerBal.makingPaise, '0');

  const fin = computeFinancialSummary(ws.transactions, { fromDate: '2026-12-01', toDate: '2026-12-31', locationScope: 'Showroom' });
  assert.equal(fin.salesInvoicedPaise, 0n);
  assert.equal(fin.makingOnSalesPaise, 0n);
  assert.equal(formatGrams(fin.netFineMovementMg), '92.500 g');

  // Now reversing the purchase succeeds because downstream sale was reversed!
  await ws.reverseTransaction(owner, pur.id, 'Cancel purchase');
  const zeroStock = computeStockSummary(ws.transactions, ws.items, { asOfDate: '2026-12-02', locationScope: 'Showroom' });
  assert.equal(zeroStock.find((s) => s.itemId === item.id)!.qty, 0);
});

test('Test I: Pure silver return requires allocationNote without matching credit and updates Silver register', async () => {
  const ws = new SilverdeskWorkspace('local_preview');
  const owner = ws.getOwner();
  const party = await ws.saveCustomer(owner, { name: 'Karigar I' });

  // Without credit, MUST reject when allocationNote is empty
  await assert.rejects(() =>
    ws.postDirectPayment(owner, {
      idempotencyKey: 'i_ret_fail',
      transactionType: 'pure_silver_return',
      businessDate: '2026-12-05',
      partyId: party.id,
      location: 'Showroom',
      grossGrams: '20.000',
      purity: '99.9',
    })
  );

  // With explicit allocationNote, allowed and recorded
  await ws.postDirectPayment(owner, {
    idempotencyKey: 'i_ret_ok',
    transactionType: 'pure_silver_return',
    businessDate: '2026-12-05',
    partyId: party.id,
    location: 'Showroom',
    grossGrams: '20.000',
    purity: '99.9',
    allocationNote: 'Returning excess metal from previous year book',
  });

  // When party has matching metal advance credit, no allocationNote is needed
  const party2 = await ws.saveCustomer(owner, { name: 'Party I2' });
  await ws.postAdvance(owner, {
    idempotencyKey: 'i_adv_in',
    direction: 'inward',
    businessDate: '2026-12-05',
    partyId: party2.id,
    location: 'Showroom',
    advanceKind: 'silver_metal',
    grossGrams: '50.000',
    purity: '100',
  });
  await ws.postDirectPayment(owner, {
    idempotencyKey: 'i_ret_matched',
    transactionType: 'pure_silver_return',
    businessDate: '2026-12-06',
    partyId: party2.id,
    location: 'Showroom',
    grossGrams: '30.000',
    purity: '100',
  });

  const p2Bal = computePartyBalance(ws.transactions, party2.id, { asOfDate: '2026-12-06', locationScope: 'Showroom' });
  assert.equal(formatGrams(p2Bal.fineMg), '-20.000 g');

  const reg = computeSilverRegister(ws.transactions, { fromDate: '2026-12-01', asOfDate: '2026-12-10', locationScope: 'Showroom' });
  // +50.000 - 19.980 - 30.000 = +0.020 g
  assert.equal(formatGrams(reg.closingMg), '0.020 g');
});

test('Test J: Advances, settlements with courier, Cash register mode filter, and Financial summary', async () => {
  const ws = new SilverdeskWorkspace('local_preview');
  const owner = ws.getOwner();
  const party = await ws.saveCustomer(owner, { name: 'Party J' });

  await ws.postAdvance(owner, {
    idempotencyKey: 'j_adv_mk_in',
    direction: 'inward',
    businessDate: '2026-12-01',
    partyId: party.id,
    location: 'Showroom',
    advanceKind: 'making_charges',
    amount: '2500',
    paymentMode: 'UPI',
  });
  await ws.postAdvance(owner, {
    idempotencyKey: 'j_adv_mk_out',
    direction: 'outward',
    businessDate: '2026-12-02',
    partyId: party.id,
    location: 'Showroom',
    advanceKind: 'making_charges',
    amount: '500',
    paymentMode: 'Cash',
  });
  await ws.postSettlementPayment(owner, {
    idempotencyKey: 'j_pay_courier',
    direction: 'inward',
    settlementMethod: 'cash_against_silver',
    businessDate: '2026-12-03',
    partyId: party.id,
    location: 'Showroom',
    paymentMode: 'Bank transfer',
    totalAmount: '1200',
    makingAmount: '1000',
    courierAmount: '200',
  });
  await ws.postExpense(owner, {
    idempotencyKey: 'j_exp',
    businessDate: '2026-12-03',
    location: 'Showroom',
    amount: '150',
    paymentMode: 'Cash',
    reason: 'Tea and packing',
  });

  const allCash = computeCashRegister(ws.transactions, { fromDate: '2026-12-01', asOfDate: '2026-12-05', locationScope: 'Showroom' });
  assert.equal(formatINR(allCash.inPaise), '₹3,700');
  assert.equal(formatINR(allCash.outPaise), '₹650');
  assert.equal(formatINR(allCash.closingPaise), '₹3,050');

  const upiOnly = computeCashRegister(ws.transactions, { fromDate: '2026-12-01', asOfDate: '2026-12-05', locationScope: 'Showroom', paymentMode: 'UPI' });
  assert.equal(formatINR(upiOnly.closingPaise), '₹2,500');
  assert.equal(upiOnly.rows.length, 1);

  const fin = computeFinancialSummary(ws.transactions, { fromDate: '2026-12-01', toDate: '2026-12-05', locationScope: 'Showroom' });
  assert.equal(formatINR(fin.expensesPaise), '₹150');
  assert.equal(formatINR(fin.netCashFlowPaise), '₹3,050');
});

test('Test K: Master code sequences, normalization, validation, codeLocked, and optimistic concurrency', async () => {
  const ws = new SilverdeskWorkspace('local_preview');
  const owner = ws.getOwner();
  assert.equal(owner.code, 'U-101');

  const c1 = await ws.saveCustomer(owner, { name: 'Alpha' });
  assert.equal(c1.code, 'C-101');
  const st1 = await ws.saveStaff(owner, { fullName: 'Ravi', designation: 'Clerk', location: 'Showroom' });
  assert.equal(st1.code, 'ST-101');
  const pk1 = await ws.savePacket(owner, { name: 'Small bag', weightGrams: '0.250' });
  assert.equal(pk1.code, 'PK-101');

  // Item code uppercase normalization
  const it1 = await ws.saveItem(owner, { name: 'Anklet', code: 'ank-01', category: 'Payal', defaultBillingMethod: 'By weight' });
  assert.equal(it1.itemIdCode, 'I-101');
  assert.equal(it1.code, 'ANK-01');

  // Reject duplicate case-insensitive, >30 chars, and control characters
  await assert.rejects(() => ws.saveItem(owner, { name: 'Dup', code: 'ANK-01', defaultBillingMethod: 'By weight' }));
  await assert.rejects(() => ws.saveItem(owner, { name: 'Long', code: 'A'.repeat(31), defaultBillingMethod: 'By weight' }));
  await assert.rejects(() => ws.saveItem(owner, { name: 'Bad', code: 'AB\nCD', defaultBillingMethod: 'By weight' }));

  // Optimistic concurrency conflict (expectedVersion mismatch)
  await assert.rejects(() =>
    ws.saveCustomer(owner, { id: c1.id, name: 'Stale Write', expectedVersion: 999 })
  );

  // Code locks after item is used in a transaction
  await ws.postInvoice(owner, {
    idempotencyKey: 'k_lock', direction: 'inward', businessDate: '2026-12-01', partyId: c1.id, location: 'Showroom',
    lines: [{ id: '1', itemCode: 'ANK-01', qty: '1', billingMethod: 'By weight', grossGrams: '50.000', purity: '92.5', silverRate: '', silverDiscount: '', makingRate: '', makingDiscount: '', unitPrice: '', packets: [] }],
  });
  const locked = ws.items.find((i) => i.id === it1.id)!;
  assert.equal(locked.codeLocked, true);
  await assert.rejects(() =>
    ws.saveItem(owner, { id: it1.id, name: 'Anklet', code: 'ANK-02', defaultBillingMethod: 'By weight' })
  );
});

test('Test L: Multi-lot partial per-piece outward residual weight tracking & owner RBAC guards', async () => {
  const ws = new SilverdeskWorkspace('local_preview');
  const owner = ws.getOwner();
  const sup = await ws.saveCustomer(owner, { name: 'Supplier L' });
  const buyer = await ws.saveCustomer(owner, { name: 'Buyer L' });
  const item = await ws.saveItem(owner, { name: 'Chain L', code: 'CHL', category: 'Chain', defaultBillingMethod: 'By weight' });

  // Lot 1: 1 pc, 20g @ 100%
  await ws.postInvoice(owner, {
    idempotencyKey: 'l_in1', direction: 'inward', businessDate: '2026-12-01', partyId: sup.id, location: 'Showroom',
    lines: [{ id: '1', itemCode: 'CHL', qty: '1', billingMethod: 'By weight', grossGrams: '20.000', purity: '100', silverRate: '', silverDiscount: '', makingRate: '', makingDiscount: '', unitPrice: '', packets: [] }],
  });
  // Lot 2: 2 pcs, 50g @ 100%
  await ws.postInvoice(owner, {
    idempotencyKey: 'l_in2', direction: 'inward', businessDate: '2026-12-02', partyId: sup.id, location: 'Showroom',
    lines: [{ id: '1', itemCode: 'CHL', qty: '2', billingMethod: 'By weight', grossGrams: '50.000', purity: '100', silverRate: '', silverDiscount: '', makingRate: '', makingDiscount: '', unitPrice: '', packets: [] }],
  });

  // Sell 2 pcs flat per-piece with confirmed total weight 45g (must take 20g from lot 1, and ONLY 25g from lot 2 — leaving 1 pc / 25g!)
  await ws.postInvoice(owner, {
    idempotencyKey: 'l_s1', direction: 'outward', businessDate: '2026-12-03', partyId: buyer.id, location: 'Showroom',
    lines: [{
      id: '1', itemCode: 'CHL', qty: '2', billingMethod: 'Per piece', grossGrams: '', purity: '',
      silverRate: '', silverDiscount: '', makingRate: '', makingDiscount: '', unitPrice: '4000', packets: [],
      confirmActualGrams: '45.000', confirmFineGrams: '45.000',
    }],
  });

  const stock = computeStockSummary(ws.transactions, ws.items, { asOfDate: '2026-12-03', locationScope: 'Showroom' });
  const chl = stock.find((s) => s.itemId === item.id)!;
  assert.equal(chl.qty, 1);
  assert.equal(formatGrams(chl.actualMg), '25.000 g');
  assert.equal(formatGrams(chl.fineMg), '25.000 g');
  assert.equal(chl.lots.length, 1);
  assert.equal(chl.lots[0].qtyRemaining, 1);
  assert.equal(formatGrams(chl.lots[0].actualMgRemaining), '25.000 g');

  // RBAC: non-owner cannot save users, update security, approve/revoke devices, or reverse transactions
  const staffUser = await ws.saveUser(owner, {
    fullName: 'Staff L',
    email: 'staff@example.invalid',
    role: 'Staff',
    status: 'Active',
    modules: ['Dashboard', 'Outwards'],
  });
  await assert.rejects(() => ws.saveUser(staffUser, { fullName: 'X', email: 'x@example.invalid', role: 'Staff', status: 'Active', modules: [] }));
  await assert.rejects(() => ws.updateSecurity(staffUser, { mfaRequired: false }));
  await assert.rejects(() => ws.approveDevice(staffUser, 'Fake Phone'));
  await assert.rejects(() => ws.revokeDevice(staffUser, 'fake'));
  await assert.rejects(() => ws.reverseTransaction(staffUser, ws.transactions[0].id, 'Unauthorized'));
});


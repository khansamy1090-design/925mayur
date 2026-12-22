import {
  computeFineMg,
  computePieceAmountPaise,
  computeRateCutFineMg,
  computeWeightAmountPaise,
  isValidDateStr,
  parseGramsToMg,
  parsePositiveInt,
  parsePurityToMilli,
  parseRateToScaled,
  parseRupeesToPaise,
  PURITY_DIVISOR,
  toBigInt,
} from './exact.ts';
import { TRANSACTION_META } from './constants.ts';
import type {
  BillingMethod,
  InvoiceLine,
  InvoiceLinePacket,
  ItemMaster,
  LocationScope,
  PacketPreset,
  PartyBalanceBreakdown,
  PartyLedgerEntryRow,
  PhysicalLocation,
  RateCutRow,
  RegisterRow,
  StockItemSummary,
  StockLotSummary,
  TransactionRecord,
  TransactionType,
} from './types.ts';

export interface DraftPacketInput {
  id: string;
  presetId: string | null;
  weightEach: string;
  count: string;
}

export interface DraftLineInput {
  id: string;
  itemCode: string;
  qty: string;
  billingMethod: BillingMethod;
  grossGrams: string;
  purity: string;
  silverRate: string;
  silverDiscount: string;
  makingRate: string;
  makingDiscount: string;
  unitPrice: string;
  packets: DraftPacketInput[];
  physicalLotId?: string | null;
  confirmActualGrams?: string;
  confirmFineGrams?: string;
}

export interface ComputedInvoiceResult {
  valid: boolean;
  errors: Record<string, string>; // fieldKey -> message
  errorList: string[];
  lines: InvoiceLine[];
  totalQty: number;
  grossMg: bigint;
  packetTotalMg: bigint;
  totalActualMg: bigint;
  unpricedActualMg: bigint;
  unpricedFineMg: bigint;
  fineMg: bigint;
  silverAmountPaise: bigint;
  makingChargesPaise: bigint;
  pieceAmountPaise: bigint;
  totalAmountPaise: bigint;
  hasWeightedLines: boolean;
  hasPricedWeightedLines: boolean;
  hasUnpricedWeightedLines: boolean;
  weightHighlight: 'red' | 'neutral';
  showMixedUnpriced: boolean;
}

export function computeInvoiceDraft(
  draftLines: DraftLineInput[],
  items: ItemMaster[],
  presets: PacketPreset[],
  options?: { allowEmptyItemCode?: boolean }
): ComputedInvoiceResult {
  const errors: Record<string, string> = {};
  const errorList: string[] = [];
  const addErr = (key: string, msg: string) => {
    errors[key] = msg;
    errorList.push(msg);
  };

  if (!draftLines.length) {
    addErr('lines', 'Add at least one item line.');
  }

  const itemsByCode = new Map<string, ItemMaster>();
  for (const it of items) {
    itemsByCode.set(it.code.trim().toUpperCase(), it);
  }
  const presetsById = new Map<string, PacketPreset>();
  for (const p of presets) {
    presetsById.set(p.id, p);
  }

  const lines: InvoiceLine[] = [];
  let totalQty = 0;
  let grossMgSum = 0n;
  let packetTotalMgSum = 0n;
  let totalActualMgSum = 0n;
  let unpricedActualMgSum = 0n;
  let unpricedFineMgSum = 0n;
  let fineMgSum = 0n;
  let silverAmountSum = 0n;
  let makingAmountSum = 0n;
  let pieceAmountSum = 0n;
  let hasWeightedLines = false;
  let hasPricedWeightedLines = false;
  let hasUnpricedWeightedLines = false;

  draftLines.forEach((raw, idx) => {
    const label = `Item ${idx + 1}`;
    const code = raw.itemCode.trim().toUpperCase();
    const matchedItem = code ? itemsByCode.get(code) : undefined;
    if (!code) {
      if (!options?.allowEmptyItemCode) {
        addErr(`line.${raw.id}.itemCode`, `${label}: Item code is required.`);
      }
    } else if (!matchedItem) {
      addErr(`line.${raw.id}.itemCode`, `${label}: Unknown item code "${code}". Add item first.`);
    }

    const qtyRes = parsePositiveInt(raw.qty, `${label} Quantity`);
    if (!qtyRes.ok) addErr(`line.${raw.id}.qty`, qtyRes.error!);
    const qty = qtyRes.ok ? qtyRes.value : 0;

    let grossMg = 0n;
    let packetSumMg = 0n;
    let actualMg = 0n;
    let purityMilli = PURITY_DIVISOR;
    let fineMg = 0n;
    let silverRateScaled = 0n;
    let silverRateEntered = false;
    let silverGrossPaise = 0n;
    let silverDiscountPaise = 0n;
    let silverAmountPaise = 0n;
    let makingRateScaled = 0n;
    let makingGrossPaise = 0n;
    let makingDiscountPaise = 0n;
    let makingAmountPaise = 0n;
    let unitPricePaise = 0n;
    let pieceAmountPaise = 0n;
    let lineTotalPaise = 0n;
    const computedPackets: InvoiceLinePacket[] = [];

    if (raw.billingMethod === 'By weight') {
      hasWeightedLines = true;
      const gRes = parseGramsToMg(raw.grossGrams, { fieldName: `${label} Gross weight` });
      if (!gRes.ok) {
        addErr(`line.${raw.id}.grossGrams`, gRes.error!);
      } else if (gRes.value <= 0n) {
        addErr(`line.${raw.id}.grossGrams`, `${label}: Gross weight must be greater than 0.`);
      } else {
        grossMg = gRes.value;
      }

      const pRes = parsePurityToMilli(raw.purity, { allowEmpty: true, fieldName: `${label} Purity` });
      if (!pRes.ok) {
        addErr(`line.${raw.id}.purity`, pRes.error!);
      } else {
        purityMilli = pRes.value;
      }

      // Packet deductions
      for (let pIdx = 0; pIdx < raw.packets.length; pIdx++) {
        const pkt = raw.packets[pIdx];
        const wEmpty = pkt.weightEach.trim() === '';
        const cEmpty = pkt.count.trim() === '';
        if (wEmpty && cEmpty) continue;
        const wRes = parseGramsToMg(pkt.weightEach, { fieldName: `${label} Packet ${pIdx + 1} weight` });
        const cRes = parsePositiveInt(pkt.count, `${label} Packet ${pIdx + 1} count`);
        if (!wRes.ok) addErr(`line.${raw.id}.packet.${pkt.id}.weight`, wRes.error!);
        else if (wRes.value <= 0n) addErr(`line.${raw.id}.packet.${pkt.id}.weight`, `${label} Packet ${pIdx + 1} weight must be positive.`);
        if (!cRes.ok) addErr(`line.${raw.id}.packet.${pkt.id}.count`, cRes.error!);
        if (wRes.ok && wRes.value > 0n && cRes.ok) {
          const totalMg = wRes.value * BigInt(cRes.value);
          packetSumMg += totalMg;
          const preset = pkt.presetId ? presetsById.get(pkt.presetId) : undefined;
          computedPackets.push({
            id: pkt.id,
            presetId: preset ? preset.id : null,
            presetName: preset ? preset.name : null,
            weightEachMg: wRes.value.toString(),
            count: cRes.value,
            totalMg: totalMg.toString(),
          });
        }
      }

      actualMg = grossMg - packetSumMg;
      if (grossMg > 0n && actualMg <= 0n) {
        addErr(`line.${raw.id}.grossGrams`, `${label}: Actual silver weight after packets must be positive.`);
        actualMg = 0n;
      }

      if (actualMg > 0n && pRes.ok) {
        fineMg = computeFineMg(actualMg, purityMilli);
        if (fineMg <= 0n) {
          addErr(`line.${raw.id}.purity`, `${label}: Fine silver cannot round to 0.000 g.`);
        }
      }

      // Silver rate & discount
      const srRaw = raw.silverRate.trim();
      const srRes = parseRateToScaled(srRaw, { allowEmpty: true, fieldName: `${label} Silver rate` });
      if (!srRes.ok) {
        addErr(`line.${raw.id}.silverRate`, srRes.error!);
      } else {
        silverRateScaled = srRes.value;
        silverRateEntered = srRaw !== '' && silverRateScaled > 0n;
      }

      const sdRes = parseRupeesToPaise(raw.silverDiscount, { allowEmpty: true, allowNegative: false, fieldName: `${label} Silver discount` });
      if (!sdRes.ok) {
        addErr(`line.${raw.id}.silverDiscount`, sdRes.error!);
      } else {
        silverDiscountPaise = sdRes.value;
      }

      if (!silverRateEntered) {
        hasUnpricedWeightedLines = true;
        if (silverDiscountPaise > 0n) {
          addErr(`line.${raw.id}.silverDiscount`, `${label}: Silver discount must be zero when silver rate is blank or zero.`);
        }
        silverGrossPaise = 0n;
        silverAmountPaise = 0n;
        unpricedActualMgSum += actualMg;
        unpricedFineMgSum += fineMg;
      } else {
        hasPricedWeightedLines = true;
        silverGrossPaise = computeWeightAmountPaise(actualMg, silverRateScaled);
        if (silverDiscountPaise > silverGrossPaise) {
          addErr(`line.${raw.id}.silverDiscount`, `${label}: Silver discount cannot exceed silver amount.`);
          silverAmountPaise = 0n;
        } else {
          silverAmountPaise = silverGrossPaise - silverDiscountPaise;
        }
      }

      // Making rate & discount (uses ACTUAL silver)
      const mrRes = parseRateToScaled(raw.makingRate, { allowEmpty: true, fieldName: `${label} Making rate` });
      if (!mrRes.ok) {
        addErr(`line.${raw.id}.makingRate`, mrRes.error!);
      } else {
        makingRateScaled = mrRes.value;
      }
      const mdRes = parseRupeesToPaise(raw.makingDiscount, { allowEmpty: true, allowNegative: false, fieldName: `${label} Making discount` });
      if (!mdRes.ok) {
        addErr(`line.${raw.id}.makingDiscount`, mdRes.error!);
      } else {
        makingDiscountPaise = mdRes.value;
      }
      if (makingRateScaled > 0n && actualMg > 0n) {
        makingGrossPaise = computeWeightAmountPaise(actualMg, makingRateScaled);
      } else {
        makingGrossPaise = 0n;
      }
      if (makingDiscountPaise > makingGrossPaise) {
        addErr(`line.${raw.id}.makingDiscount`, `${label}: Making discount cannot exceed making charge.`);
        makingAmountPaise = 0n;
      } else {
        makingAmountPaise = makingGrossPaise - makingDiscountPaise;
      }

      lineTotalPaise = silverAmountPaise + makingAmountPaise;
      grossMgSum += grossMg;
      packetTotalMgSum += packetSumMg;
      totalActualMgSum += actualMg;
      fineMgSum += fineMg;
      silverAmountSum += silverAmountPaise;
      makingAmountSum += makingAmountPaise;
    } else {
      // Per piece
      const upRes = parseRupeesToPaise(raw.unitPrice, { allowEmpty: false, allowNegative: false, fieldName: `${label} Price per piece` });
      if (!upRes.ok) {
        addErr(`line.${raw.id}.unitPrice`, upRes.error!);
      } else if (upRes.value <= 0n) {
        addErr(`line.${raw.id}.unitPrice`, `${label}: Price per piece must be greater than 0.`);
      } else {
        unitPricePaise = upRes.value;
      }
      pieceAmountPaise = qty > 0 && unitPricePaise > 0n ? computePieceAmountPaise(qty, unitPricePaise) : 0n;
      lineTotalPaise = pieceAmountPaise;
      pieceAmountSum += pieceAmountPaise;
    }

    totalQty += qty;

    let physicalActualMg = raw.billingMethod === 'By weight' ? actualMg : 0n;
    let physicalFineMg = raw.billingMethod === 'By weight' ? fineMg : 0n;
    if (raw.billingMethod === 'Per piece' && (raw.confirmActualGrams || '').trim() !== '') {
      const ca = parseGramsToMg(raw.confirmActualGrams, { allowNegative: false, fieldName: `${label} Measured actual weight` });
      if (ca.ok) physicalActualMg = ca.value;
    }
    if (raw.billingMethod === 'Per piece' && (raw.confirmFineGrams || '').trim() !== '') {
      const cf = parseGramsToMg(raw.confirmFineGrams, { allowNegative: false, fieldName: `${label} Measured fine weight` });
      if (cf.ok) physicalFineMg = cf.value;
    }

    lines.push({
      id: raw.id,
      lineOrder: idx,
      itemId: matchedItem?.id || '',
      itemCode: matchedItem?.code || code,
      itemName: matchedItem?.name || '',
      categorySnapshot: matchedItem?.category || '',
      qty,
      billingMethod: raw.billingMethod,
      grossMg: grossMg.toString(),
      packetTotalMg: packetSumMg.toString(),
      actualMg: actualMg.toString(),
      purityMilli: purityMilli.toString(),
      fineMg: fineMg.toString(),
      silverRateScaled: silverRateScaled.toString(),
      silverRateEntered,
      silverGrossPaise: silverGrossPaise.toString(),
      silverDiscountPaise: silverDiscountPaise.toString(),
      silverAmountPaise: silverAmountPaise.toString(),
      makingRateScaled: makingRateScaled.toString(),
      makingGrossPaise: makingGrossPaise.toString(),
      makingDiscountPaise: makingDiscountPaise.toString(),
      makingAmountPaise: makingAmountPaise.toString(),
      unitPricePaise: unitPricePaise.toString(),
      pieceAmountPaise: pieceAmountPaise.toString(),
      physicalLotId: raw.physicalLotId || null,
      physicalActualMg: physicalActualMg.toString(),
      physicalFineMg: physicalFineMg.toString(),
      lineTotalPaise: lineTotalPaise.toString(),
      packets: computedPackets,
    });
  });

  const totalAmountPaise = silverAmountSum + makingAmountSum + pieceAmountSum;
  const weightHighlight: 'red' | 'neutral' =
    hasWeightedLines && hasUnpricedWeightedLines && !hasPricedWeightedLines ? 'red' : 'neutral';
  const showMixedUnpriced = hasWeightedLines && hasPricedWeightedLines && hasUnpricedWeightedLines;

  return {
    valid: errorList.length === 0,
    errors,
    errorList,
    lines,
    totalQty,
    grossMg: grossMgSum,
    packetTotalMg: packetTotalMgSum,
    totalActualMg: totalActualMgSum,
    unpricedActualMg: unpricedActualMgSum,
    unpricedFineMg: unpricedFineMgSum,
    fineMg: fineMgSum,
    silverAmountPaise: silverAmountSum,
    makingChargesPaise: makingAmountSum,
    pieceAmountPaise: pieceAmountSum,
    totalAmountPaise,
    hasWeightedLines,
    hasPricedWeightedLines,
    hasUnpricedWeightedLines,
    weightHighlight,
    showMixedUnpriced,
  };
}

/** Deterministic ordering for chronological replay */
export function sortTransactionsChronologically(txs: TransactionRecord[]): TransactionRecord[] {
  return [...txs].sort((a, b) => {
    if (a.businessDate !== b.businessDate) return a.businessDate < b.businessDate ? -1 : 1;
    if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
    return a.seqNumber - b.seqNumber;
  });
}

export function sortTransactionsNewestFirst(txs: TransactionRecord[]): TransactionRecord[] {
  return sortTransactionsChronologically(txs).reverse();
}

/** Compute stock per item and per location as of a given business date (inclusive). */
export function computeStockSummary(
  transactions: TransactionRecord[],
  items: ItemMaster[],
  options: { asOfDate: string; locationScope: LocationScope }
): StockItemSummary[] {
  const map = new Map<string, StockItemSummary>();
  const lotMap = new Map<string, StockLotSummary>();
  const fifoAllocations = new Map<string, Array<{ lotId: string; takeQty: number; takeAct: bigint; takeFine: bigint }>>();

  const ensureItem = (itemId: string, fallback?: { code: string; name: string; category: string }) => {
    let entry = map.get(itemId);
    if (!entry) {
      const m = items.find((i) => i.id === itemId);
      entry = {
        itemId,
        itemCode: m?.code || fallback?.code || '',
        itemName: m?.name || fallback?.name || '',
        category: m?.category || fallback?.category || '',
        defaultBillingMethod: m?.defaultBillingMethod || 'By weight',
        qty: 0,
        actualMg: '0',
        fineMg: '0',
        showroom: { qty: 0, actualMg: '0', fineMg: '0' },
        warehouse: { qty: 0, actualMg: '0', fineMg: '0' },
        lots: [],
      };
      map.set(itemId, entry);
    }
    return entry;
  };

  for (const it of items) {
    ensureItem(it.id);
  }

  const sorted = sortTransactionsChronologically(
    transactions.filter((t) => t.businessDate <= options.asOfDate)
  );

  for (const tx of sorted) {
    if (tx.type !== 'jewellery_purchase' && tx.type !== 'jewellery_sale') continue;
    const isInbound = tx.type === 'jewellery_purchase';
    const sign = tx.isReversal ? (isInbound ? -1 : 1) : isInbound ? 1 : -1;
    const locKey = tx.location === 'Showroom' ? 'showroom' : 'warehouse';

    for (const line of tx.lines) {
      if (!line.itemId) continue;
      const entry = ensureItem(line.itemId, {
        code: line.itemCode,
        name: line.itemName,
        category: line.categorySnapshot,
      });

      const aMg = toBigInt(line.billingMethod === 'By weight' ? line.actualMg : line.physicalActualMg);
      const fMg = toBigInt(line.billingMethod === 'By weight' ? line.fineMg : line.physicalFineMg);

      // Update location bucket
      entry[locKey].qty += sign * line.qty;
      entry[locKey].actualMg = (toBigInt(entry[locKey].actualMg) + BigInt(sign) * aMg).toString();
      entry[locKey].fineMg = (toBigInt(entry[locKey].fineMg) + BigInt(sign) * fMg).toString();

      // Track lots for residual-weight per-piece sales
      if (isInbound && !tx.isReversal) {
        const lotId = `${tx.id}:${line.id}`;
        lotMap.set(lotId, {
          lotId,
          itemId: line.itemId,
          itemCode: entry.itemCode,
          itemName: entry.itemName,
          category: entry.category,
          location: tx.location,
          sourceTxId: tx.id,
          sourceRef: tx.reference,
          businessDate: tx.businessDate,
          qtyRemaining: line.qty,
          actualMgRemaining: aMg.toString(),
          fineMgRemaining: fMg.toString(),
          originalQty: line.qty,
          originalActualMg: aMg.toString(),
          originalFineMg: fMg.toString(),
          originallyWeighed: line.billingMethod === 'By weight',
        });
      } else if (!isInbound && !tx.isReversal) {
        if (line.physicalLotId && lotMap.has(line.physicalLotId)) {
          const lot = lotMap.get(line.physicalLotId)!;
          lot.qtyRemaining -= line.qty;
          lot.actualMgRemaining = (toBigInt(lot.actualMgRemaining) - aMg).toString();
          lot.fineMgRemaining = (toBigInt(lot.fineMgRemaining) - fMg).toString();
        } else {
          // FIFO allocate from remaining lots at that location
          const recorded: Array<{ lotId: string; takeQty: number; takeAct: bigint; takeFine: bigint }> = [];
          let remQty = line.qty;
          let remAct = aMg;
          let remFine = fMg;
          for (const lot of lotMap.values()) {
            if (remQty <= 0) break;
            if (lot.itemId !== line.itemId || lot.location !== tx.location || lot.qtyRemaining <= 0) continue;
            const take = Math.min(lot.qtyRemaining, remQty);
            const lotAct = toBigInt(lot.actualMgRemaining);
            const lotFine = toBigInt(lot.fineMgRemaining);
            const takeAct = take === lot.qtyRemaining ? lotAct : remAct < lotAct ? remAct : lotAct;
            const takeFine = take === lot.qtyRemaining ? lotFine : remFine < lotFine ? remFine : lotFine;
            lot.qtyRemaining -= take;
            lot.actualMgRemaining = (lotAct - takeAct).toString();
            lot.fineMgRemaining = (lotFine - takeFine).toString();
            recorded.push({ lotId: lot.lotId, takeQty: take, takeAct, takeFine });
            remQty -= take;
            remAct -= takeAct;
            remFine -= takeFine;
          }
          fifoAllocations.set(`${tx.id}:${line.id}`, recorded);
        }
      } else if (tx.isReversal && tx.reversalOfTxId) {
        // Restore or remove lot deltas for reversed transactions
        const origKey = `${tx.reversalOfTxId}:${line.id}`;
        if (isInbound && lotMap.has(origKey)) {
          const lot = lotMap.get(origKey)!;
          lot.qtyRemaining -= line.qty;
          lot.actualMgRemaining = (toBigInt(lot.actualMgRemaining) - aMg).toString();
          lot.fineMgRemaining = (toBigInt(lot.fineMgRemaining) - fMg).toString();
        } else if (!isInbound) {
          if (line.physicalLotId && lotMap.has(line.physicalLotId)) {
            const lot = lotMap.get(line.physicalLotId)!;
            lot.qtyRemaining += line.qty;
            lot.actualMgRemaining = (toBigInt(lot.actualMgRemaining) + aMg).toString();
            lot.fineMgRemaining = (toBigInt(lot.fineMgRemaining) + fMg).toString();
          } else if (fifoAllocations.has(origKey)) {
            for (const alloc of fifoAllocations.get(origKey)!) {
              const lot = lotMap.get(alloc.lotId);
              if (!lot) continue;
              lot.qtyRemaining += alloc.takeQty;
              lot.actualMgRemaining = (toBigInt(lot.actualMgRemaining) + alloc.takeAct).toString();
              lot.fineMgRemaining = (toBigInt(lot.fineMgRemaining) + alloc.takeFine).toString();
            }
          }
        }
      }
    }
  }

  for (const lot of lotMap.values()) {
    const item = map.get(lot.itemId);
    if (item && lot.qtyRemaining > 0) {
      if (options.locationScope === 'All locations' || options.locationScope === lot.location) {
        item.lots.push(lot);
      }
    }
  }

  const results: StockItemSummary[] = [];
  for (const item of map.values()) {
    if (options.locationScope === 'Showroom') {
      item.qty = item.showroom.qty;
      item.actualMg = item.showroom.actualMg;
      item.fineMg = item.showroom.fineMg;
    } else if (options.locationScope === 'Warehouse') {
      item.qty = item.warehouse.qty;
      item.actualMg = item.warehouse.actualMg;
      item.fineMg = item.warehouse.fineMg;
    } else {
      item.qty = item.showroom.qty + item.warehouse.qty;
      item.actualMg = (toBigInt(item.showroom.actualMg) + toBigInt(item.warehouse.actualMg)).toString();
      item.fineMg = (toBigInt(item.showroom.fineMg) + toBigInt(item.warehouse.fineMg)).toString();
    }
    results.push(item);
  }

  return results.sort((a, b) => a.itemName.localeCompare(b.itemName));
}

/**
 * Validate chronological running stock balances for all dates from start through end.
 * Used before committing ANY sale, backdated entry, or reversal to guarantee no date dips negative!
 */
export function validateChronologicalStock(
  allTransactions: TransactionRecord[],
  items: ItemMaster[],
  affectedItemIds?: Set<string>
): { ok: boolean; error?: string } {
  const running = new Map<string, { qty: number; actualMg: bigint; fineMg: bigint }>();
  const itemById = new Map(items.map((i) => [i.id, i]));
  const reversedOriginalIds = new Set<string>();
  for (const tx of allTransactions) {
    if (tx.isReversal && tx.reversalOfTxId) {
      reversedOriginalIds.add(tx.reversalOfTxId);
    }
  }
  const sorted = sortTransactionsChronologically(allTransactions);

  for (const tx of sorted) {
    if (tx.type !== 'jewellery_purchase' && tx.type !== 'jewellery_sale') continue;
    if (tx.isReversal || reversedOriginalIds.has(tx.id)) continue;
    const isInbound = tx.type === 'jewellery_purchase';
    const sign = isInbound ? 1 : -1;

    for (const line of tx.lines) {
      if (!line.itemId) continue;
      if (affectedItemIds && !affectedItemIds.has(line.itemId)) continue;
      const key = `${line.itemId}::${tx.location}`;
      const cur = running.get(key) || { qty: 0, actualMg: 0n, fineMg: 0n };
      const aMg = toBigInt(line.billingMethod === 'By weight' ? line.actualMg : line.physicalActualMg);
      const fMg = toBigInt(line.billingMethod === 'By weight' ? line.fineMg : line.physicalFineMg);

      cur.qty += sign * line.qty;
      cur.actualMg += BigInt(sign) * aMg;
      cur.fineMg += BigInt(sign) * fMg;
      running.set(key, cur);

      if (cur.qty < 0) {
        const it = itemById.get(line.itemId);
        return {
          ok: false,
          error: `Insufficient stock for ${it?.code || line.itemCode} at ${tx.location} on ${tx.businessDate} (${tx.reference}). Balance would become ${cur.qty} pcs.`,
        };
      }
      if (cur.actualMg < 0n) {
        const it = itemById.get(line.itemId);
        return {
          ok: false,
          error: `Insufficient actual silver weight for ${it?.code || line.itemCode} at ${tx.location} on ${tx.businessDate} (${tx.reference}).`,
        };
      }
      if (cur.fineMg < 0n) {
        const it = itemById.get(line.itemId);
        return {
          ok: false,
          error: `Insufficient fine silver weight for ${it?.code || line.itemCode} at ${tx.location} on ${tx.businessDate} (${tx.reference}).`,
        };
      }
    }
  }
  return { ok: true };
}

/**
 * Signed ledger deltas contributed by a single transaction.
 * Convention: POSITIVE = Customer owes the shop (To collect). NEGATIVE = Shop owes customer / Advance.
 */
export function getPartyDeltas(tx: TransactionRecord): {
  fineChangeMg: bigint;
  silverAmountChangePaise: bigint;
  makingChangePaise: bigint;
  pieceChangePaise: bigint;
  rateCutWeightMg: bigint;
} {
  const m = tx.isReversal ? -1n : 1n;
  let fine = 0n;
  let silverAmt = 0n;
  let making = 0n;
  let piece = 0n;
  let rateCut = 0n;

  switch (tx.type) {
    case 'jewellery_sale':
      // Unpriced fine silver is owed in grams; priced silver is owed in ₹
      fine = toBigInt(tx.unpricedFineMg);
      silverAmt = toBigInt(tx.silverAmountPaise);
      making = toBigInt(tx.makingChargesPaise);
      piece = toBigInt(tx.pieceAmountPaise);
      break;
    case 'jewellery_purchase':
      // Shop owes party
      fine = -toBigInt(tx.unpricedFineMg);
      silverAmt = -toBigInt(tx.silverAmountPaise);
      making = -toBigInt(tx.makingChargesPaise);
      piece = -toBigInt(tx.pieceAmountPaise);
      break;
    case 'physical_silver_received':
      // Party gave physical silver to shop -> reduces what party owes
      fine = -toBigInt(tx.fineMg);
      making = -toBigInt(tx.makingChargesPaise);
      piece = -toBigInt(tx.pieceAmountPaise);
      break;
    case 'physical_silver_given':
      // Shop gave physical silver to party -> reduces what shop owes
      fine = toBigInt(tx.fineMg);
      making = toBigInt(tx.makingChargesPaise);
      piece = toBigInt(tx.pieceAmountPaise);
      break;
    case 'cash_against_silver_received':
      // Customer pays cash: priced silver clears ₹ bucket; genuine rate cut clears gram bucket
      rateCut = toBigInt(tx.rateCutWeightMg);
      fine = -rateCut;
      silverAmt = -toBigInt(tx.pricedSilverPaidPaise);
      making = -toBigInt(tx.makingChargesPaise);
      piece = -toBigInt(tx.pieceAmountPaise);
      break;
    case 'cash_against_silver_paid':
      rateCut = toBigInt(tx.rateCutWeightMg);
      fine = rateCut;
      silverAmt = toBigInt(tx.pricedSilverPaidPaise);
      making = toBigInt(tx.makingChargesPaise);
      piece = toBigInt(tx.pieceAmountPaise);
      break;
    case 'advance_deposit':
      // Customer deposits advance to shop -> shop holds credit (-ve)
      if (tx.advanceKind === 'silver_metal') fine = -toBigInt(tx.fineMg);
      else making = -toBigInt(tx.makingChargesPaise);
      break;
    case 'advance_payment':
      // Shop pays advance to party -> party owes shop (+ve / Advance paid)
      if (tx.advanceKind === 'silver_metal') fine = toBigInt(tx.fineMg);
      else making = toBigInt(tx.makingChargesPaise);
      break;
    case 'making_received':
      making = -toBigInt(tx.makingChargesPaise);
      break;
    case 'making_transferred':
      making = toBigInt(tx.makingChargesPaise);
      break;
    case 'piece_received':
      piece = -toBigInt(tx.pieceAmountPaise);
      break;
    case 'piece_transferred':
      piece = toBigInt(tx.pieceAmountPaise);
      break;
    case 'pure_silver_return':
      // Physical silver returned to party -> increases net balance (clears credit / advance received first)
      fine = toBigInt(tx.fineMg);
      break;
    case 'expense':
      break;
  }

  return {
    fineChangeMg: fine * m,
    silverAmountChangePaise: silverAmt * m,
    makingChangePaise: making * m,
    pieceChangePaise: piece * m,
    rateCutWeightMg: rateCut * m,
  };
}

/**
 * Compute party balances as of a given business date and location scope.
 * Keeps separate open buckets and tracks whether negative balances are Advance received vs To pay,
 * and positive balances are To collect vs Advance paid!
 */
export function computePartyBalance(
  transactions: TransactionRecord[],
  partyId: string,
  options: { asOfDate: string; locationScope: LocationScope }
): PartyBalanceBreakdown {
  const filtered = sortTransactionsChronologically(
    transactions.filter(
      (t) =>
        t.partyId === partyId &&
        t.businessDate <= options.asOfDate &&
        (options.locationScope === 'All locations' || t.location === options.locationScope)
    )
  );

  let fineNet = 0n;
  let silverNet = 0n;
  let makingNet = 0n;
  let pieceNet = 0n;

  // Origin trackers: track whether excess comes from advances/overpayments
  let advRecFine = 0n;
  let advPaidFine = 0n;
  let advRecMaking = 0n;
  let advPaidMaking = 0n;
  let advRecSilver = 0n;
  let advPaidSilver = 0n;
  let advRecPiece = 0n;
  let advPaidPiece = 0n;

  // Apply bucket update helper
  const applyBucket = (
    cur: bigint,
    delta: bigint,
    source: 'sale' | 'purchase' | 'in_pay' | 'out_pay' | 'adv_in' | 'adv_out'
  ): { next: bigint; incAdvRec: bigint; incAdvPaid: bigint } => {
    const next = cur + delta;
    let incAdvRec = 0n;
    let incAdvPaid = 0n;
    if (source === 'adv_in' && delta < 0n) incAdvRec = next < 0n ? (-delta < -next ? -delta : -next) : 0n;
    if (source === 'in_pay' && delta < 0n && next < 0n) {
      incAdvRec = cur >= 0n ? -next : -delta;
    }
    if (source === 'adv_out' && delta > 0n) incAdvPaid = next > 0n ? (delta < next ? delta : next) : 0n;
    if (source === 'out_pay' && delta > 0n && next > 0n) {
      incAdvPaid = cur <= 0n ? next : delta;
    }
    return { next, incAdvRec, incAdvPaid };
  };

  for (const tx of filtered) {
    const d = getPartyDeltas(tx);
    let src: 'sale' | 'purchase' | 'in_pay' | 'out_pay' | 'adv_in' | 'adv_out' = 'in_pay';
    if (tx.type === 'jewellery_sale') src = 'sale';
    else if (tx.type === 'jewellery_purchase') src = 'purchase';
    else if (tx.type === 'advance_deposit') src = 'adv_in';
    else if (tx.type === 'advance_payment') src = 'adv_out';
    else if (
      tx.type === 'physical_silver_given' ||
      tx.type === 'cash_against_silver_paid' ||
      tx.type === 'making_transferred' ||
      tx.type === 'piece_transferred' ||
      tx.type === 'pure_silver_return'
    ) {
      src = 'out_pay';
    } else {
      src = 'in_pay';
    }

    if (d.fineChangeMg !== 0n) {
      const r = applyBucket(fineNet, d.fineChangeMg, src);
      fineNet = r.next;
      advRecFine += r.incAdvRec;
      advPaidFine += r.incAdvPaid;
      if (fineNet >= 0n) advRecFine = 0n;
      else if (advRecFine > -fineNet) advRecFine = -fineNet;
      if (fineNet <= 0n) advPaidFine = 0n;
      else if (advPaidFine > fineNet) advPaidFine = fineNet;
    }
    if (d.silverAmountChangePaise !== 0n) {
      const r = applyBucket(silverNet, d.silverAmountChangePaise, src);
      silverNet = r.next;
      advRecSilver += r.incAdvRec;
      advPaidSilver += r.incAdvPaid;
      if (silverNet >= 0n) advRecSilver = 0n;
      else if (advRecSilver > -silverNet) advRecSilver = -silverNet;
      if (silverNet <= 0n) advPaidSilver = 0n;
      else if (advPaidSilver > silverNet) advPaidSilver = silverNet;
    }
    if (d.makingChangePaise !== 0n) {
      const r = applyBucket(makingNet, d.makingChangePaise, src);
      makingNet = r.next;
      advRecMaking += r.incAdvRec;
      advPaidMaking += r.incAdvPaid;
      if (makingNet >= 0n) advRecMaking = 0n;
      else if (advRecMaking > -makingNet) advRecMaking = -makingNet;
      if (makingNet <= 0n) advPaidMaking = 0n;
      else if (advPaidMaking > makingNet) advPaidMaking = makingNet;
    }
    if (d.pieceChangePaise !== 0n) {
      const r = applyBucket(pieceNet, d.pieceChangePaise, src);
      pieceNet = r.next;
      advRecPiece += r.incAdvRec;
      advPaidPiece += r.incAdvPaid;
      if (pieceNet >= 0n) advRecPiece = 0n;
      else if (advRecPiece > -pieceNet) advRecPiece = -pieceNet;
      if (pieceNet <= 0n) advPaidPiece = 0n;
      else if (advPaidPiece > pieceNet) advPaidPiece = pieceNet;
    }
  }

  return {
    partyId,
    fineMg: fineNet.toString(),
    silverAmountPaise: silverNet.toString(),
    makingPaise: makingNet.toString(),
    piecePaise: pieceNet.toString(),
    advanceReceivedFineMg: advRecFine.toString(),
    advancePaidFineMg: advPaidFine.toString(),
    advanceReceivedMakingPaise: advRecMaking.toString(),
    advancePaidMakingPaise: advPaidMaking.toString(),
    advanceReceivedSilverPaise: advRecSilver.toString(),
    advancePaidSilverPaise: advPaidSilver.toString(),
    advanceReceivedPiecePaise: advRecPiece.toString(),
    advancePaidPiecePaise: advPaidPiece.toString(),
    entriesCount: filtered.length,
  };
}

export function getBucketStatus(
  netVal: bigint,
  advReceived: bigint,
  advPaid: bigint
): 'to_collect' | 'advance_paid' | 'advance_received' | 'to_pay' | 'settled' {
  if (netVal > 0n) {
    return advPaid > 0n ? 'advance_paid' : 'to_collect';
  }
  if (netVal < 0n) {
    return advReceived > 0n ? 'advance_received' : 'to_pay';
  }
  return 'settled';
}

export function computePartyLedgerEntries(
  transactions: TransactionRecord[],
  partyId: string,
  options: { asOfDate: string; locationScope: LocationScope }
): PartyLedgerEntryRow[] {
  const filtered = sortTransactionsNewestFirst(
    transactions.filter(
      (t) =>
        t.partyId === partyId &&
        t.businessDate <= options.asOfDate &&
        (options.locationScope === 'All locations' || t.location === options.locationScope)
    )
  );
  return filtered.map((tx) => {
    const d = getPartyDeltas(tx);
    return {
      txId: tx.id,
      reference: tx.reference,
      businessDate: tx.businessDate,
      createdAt: tx.createdAt,
      type: tx.type,
      location: tx.location,
      fineChangeMg: d.fineChangeMg.toString(),
      silverAmountChangePaise: d.silverAmountChangePaise.toString(),
      makingChangePaise: d.makingChangePaise.toString(),
      pieceChangePaise: d.pieceChangePaise.toString(),
      rateCutWeightMg: d.rateCutWeightMg.toString(),
      rateCutRateScaled: tx.rateCutRateScaled,
      remarks: tx.remarks || tx.reasonForExpense || '',
      isReversal: tx.isReversal,
      reversedByTxId: tx.reversedByTxId,
    };
  });
}

/**
 * Silver Register (fine grams physical movements only; cash rate cuts have ZERO physical effect!).
 */
export function computeSilverRegister(
  transactions: TransactionRecord[],
  options: { asOfDate: string; locationScope: LocationScope; fromDate?: string }
): {
  openingMg: bigint;
  inMg: bigint;
  outMg: bigint;
  closingMg: bigint;
  rows: RegisterRow[];
} {
  const scoped = sortTransactionsChronologically(
    transactions.filter(
      (t) =>
        t.businessDate <= options.asOfDate &&
        (options.locationScope === 'All locations' || t.location === options.locationScope)
    )
  );

  const periodStart = options.fromDate || options.asOfDate;
  let running = 0n;
  let opening = 0n;
  let inSum = 0n;
  let outSum = 0n;
  const rows: RegisterRow[] = [];

  for (const tx of scoped) {
    let fIn = toBigInt(tx.physicalFineInMg);
    let fOut = toBigInt(tx.physicalFineOutMg);
    if (tx.isReversal) {
      const tmp = fIn;
      fIn = fOut;
      fOut = tmp;
    }
    if (fIn === 0n && fOut === 0n) continue;

    running += fIn - fOut;
    if (tx.businessDate < periodStart) {
      opening = running;
      continue;
    }
    inSum += fIn;
    outSum += fOut;
    rows.push({
      txId: tx.id,
      reference: tx.reference,
      businessDate: tx.businessDate,
      createdAt: tx.createdAt,
      location: tx.location,
      partyOrReason: tx.partySnapshot?.name || tx.reasonForExpense || tx.remarks || '—',
      movementLabel: tx.isReversal ? `Reversal · ${TRANSACTION_META[tx.type].meaning}` : TRANSACTION_META[tx.type].meaning,
      paymentMode: tx.paymentMode,
      inVal: fIn.toString(),
      outVal: fOut.toString(),
      runningBalance: running.toString(),
      type: tx.type,
      isReversal: tx.isReversal,
    });
  }

  return {
    openingMg: opening,
    inMg: inSum,
    outMg: outSum,
    closingMg: running,
    rows: rows.reverse(), // display latest first
  };
}

/**
 * Cash Register (actual money movements across modes; invoices alone never post cash!).
 */
export function computeCashRegister(
  transactions: TransactionRecord[],
  options: { asOfDate: string; locationScope: LocationScope; fromDate?: string; paymentMode?: string }
): {
  openingPaise: bigint;
  inPaise: bigint;
  outPaise: bigint;
  closingPaise: bigint;
  rows: RegisterRow[];
} {
  const scoped = sortTransactionsChronologically(
    transactions.filter(
      (t) =>
        t.businessDate <= options.asOfDate &&
        (options.locationScope === 'All locations' || t.location === options.locationScope) &&
        (!options.paymentMode || options.paymentMode === 'All payment modes' || t.paymentMode === options.paymentMode)
    )
  );

  const periodStart = options.fromDate || options.asOfDate;
  let running = 0n;
  let opening = 0n;
  let inSum = 0n;
  let outSum = 0n;
  const rows: RegisterRow[] = [];

  for (const tx of scoped) {
    let cIn = toBigInt(tx.cashInPaise);
    let cOut = toBigInt(tx.cashOutPaise);
    if (tx.isReversal) {
      const tmp = cIn;
      cIn = cOut;
      cOut = tmp;
    }
    if (cIn === 0n && cOut === 0n) continue;

    running += cIn - cOut;
    if (tx.businessDate < periodStart) {
      opening = running;
      continue;
    }
    inSum += cIn;
    outSum += cOut;
    rows.push({
      txId: tx.id,
      reference: tx.reference,
      businessDate: tx.businessDate,
      createdAt: tx.createdAt,
      location: tx.location,
      partyOrReason: tx.partySnapshot?.name || tx.reasonForExpense || tx.remarks || '—',
      movementLabel: tx.isReversal ? `Reversal · ${TRANSACTION_META[tx.type].meaning}` : TRANSACTION_META[tx.type].meaning,
      paymentMode: tx.paymentMode,
      inVal: cIn.toString(),
      outVal: cOut.toString(),
      runningBalance: running.toString(),
      type: tx.type,
      isReversal: tx.isReversal,
    });
  }

  return {
    openingPaise: opening,
    inPaise: inSum,
    outPaise: outSum,
    closingPaise: running,
    rows: rows.reverse(),
  };
}

/**
 * Rate Cut Report:
 * - Inbound cuts (cash_against_silver_received) INCREASE pending grams.
 * - Outbound cuts (cash_against_silver_paid) REDUCE pending grams.
 * - Negative closing position is labelled "Excess cut".
 * - Payments against already-priced silver lines are NOT rate cuts!
 */
export function computeRateCutReport(
  transactions: TransactionRecord[],
  options: { fromDate: string; toDate: string; locationScope: LocationScope }
): {
  openingPendingMg: bigint;
  cutsInMg: bigint;
  cutsPaidMg: bigint;
  closingPendingMg: bigint;
  rows: RateCutRow[];
} {
  const scoped = sortTransactionsChronologically(
    transactions.filter(
      (t) =>
        t.businessDate <= options.toDate &&
        (options.locationScope === 'All locations' || t.location === options.locationScope)
    )
  );

  let running = 0n;
  let opening = 0n;
  let cutsInSum = 0n;
  let cutsPaidSum = 0n;
  const rows: RateCutRow[] = [];

  for (const tx of scoped) {
    const w = toBigInt(tx.rateCutWeightMg);
    if (w <= 0n) continue;
    let inW = 0n;
    let paidW = 0n;
    if (tx.type === 'cash_against_silver_received') {
      if (tx.isReversal) paidW = w;
      else inW = w;
    } else if (tx.type === 'cash_against_silver_paid') {
      if (tx.isReversal) inW = w;
      else paidW = w;
    } else {
      continue;
    }

    running += inW - paidW;
    if (tx.businessDate < options.fromDate) {
      opening = running;
      continue;
    }
    cutsInSum += inW;
    cutsPaidSum += paidW;
    rows.push({
      txId: tx.id,
      reference: tx.reference,
      businessDate: tx.businessDate,
      createdAt: tx.createdAt,
      location: tx.location,
      partyOrReason: tx.partySnapshot?.name || tx.remarks || '—',
      rateScaled: tx.rateCutRateScaled,
      cutsInMg: inW.toString(),
      cutsPaidMg: paidW.toString(),
      netPendingMg: running.toString(),
      type: tx.type,
    });
  }

  return {
    openingPendingMg: opening,
    cutsInMg: cutsInSum,
    cutsPaidMg: cutsPaidSum,
    closingPendingMg: running,
    rows: rows.reverse(),
  };
}

/** Financial Reports Summary for an inclusive date range */
export function computeFinancialSummary(
  transactions: TransactionRecord[],
  options: { fromDate: string; toDate: string; locationScope: LocationScope }
) {
  const scoped = transactions.filter(
    (t) =>
      t.businessDate >= options.fromDate &&
      t.businessDate <= options.toDate &&
      (options.locationScope === 'All locations' || t.location === options.locationScope)
  );

  let salesInvoicedPaise = 0n;
  let purchasesInvoicedPaise = 0n;
  let makingOnSalesPaise = 0n;
  let expensesPaise = 0n;
  let cashInPaise = 0n;
  let cashOutPaise = 0n;
  let physicalSilverInMg = 0n;
  let physicalSilverOutMg = 0n;
  let rateCutsInMg = 0n;
  let rateCutsOutMg = 0n;

  for (const tx of scoped) {
    const s = tx.isReversal ? -1n : 1n;
    if (tx.type === 'jewellery_sale') {
      salesInvoicedPaise += s * toBigInt(tx.totalAmountPaise);
      makingOnSalesPaise += s * toBigInt(tx.makingChargesPaise);
    } else if (tx.type === 'jewellery_purchase') {
      purchasesInvoicedPaise += s * toBigInt(tx.totalAmountPaise);
    } else if (tx.type === 'expense') {
      expensesPaise += s * toBigInt(tx.totalAmountPaise);
    }

    if (!tx.isReversal) {
      cashInPaise += toBigInt(tx.cashInPaise);
      cashOutPaise += toBigInt(tx.cashOutPaise);
      physicalSilverInMg += toBigInt(tx.physicalFineInMg);
      physicalSilverOutMg += toBigInt(tx.physicalFineOutMg);
      if (tx.type === 'cash_against_silver_received') rateCutsInMg += toBigInt(tx.rateCutWeightMg);
      if (tx.type === 'cash_against_silver_paid') rateCutsOutMg += toBigInt(tx.rateCutWeightMg);
    } else {
      cashInPaise += toBigInt(tx.cashOutPaise);
      cashOutPaise += toBigInt(tx.cashInPaise);
      physicalSilverInMg += toBigInt(tx.physicalFineOutMg);
      physicalSilverOutMg += toBigInt(tx.physicalFineInMg);
      if (tx.type === 'cash_against_silver_received') rateCutsOutMg += toBigInt(tx.rateCutWeightMg);
      if (tx.type === 'cash_against_silver_paid') rateCutsInMg += toBigInt(tx.rateCutWeightMg);
    }
  }

  return {
    salesInvoicedPaise,
    purchasesInvoicedPaise,
    makingOnSalesPaise,
    expensesPaise,
    cashInPaise,
    cashOutPaise,
    netCashFlowPaise: cashInPaise - cashOutPaise,
    physicalSilverInMg,
    physicalSilverOutMg,
    netFineMovementMg: physicalSilverInMg - physicalSilverOutMg,
    rateCutsInMg,
    rateCutsOutMg,
    scopedTransactions: sortTransactionsNewestFirst(scoped),
  };
}

/** Validate common payment split for Cash against silver (strict paise equality!) */
export function validateCashAgainstSilverSplit(input: {
  totalAmount: string;
  pricedSilverAmount: string;
  rateCutAmount: string;
  ratePerGram: string;
  makingAmount: string;
  pieceAmount: string;
  courierAmount: string;
}): {
  ok: boolean;
  error?: string;
  totalPaise: bigint;
  pricedPaise: bigint;
  rateCutPaise: bigint;
  rateScaled: bigint;
  rateCutWeightMg: bigint;
  makingPaise: bigint;
  piecePaise: bigint;
  courierPaise: bigint;
  splitSumPaise: bigint;
  diffPaise: bigint;
} {
  const totalRes = parseRupeesToPaise(input.totalAmount, { allowEmpty: true, fieldName: 'Total amount' });
  const pricedRes = parseRupeesToPaise(input.pricedSilverAmount, { allowEmpty: true, fieldName: 'Priced silver (₹)' });
  const rcAmtRes = parseRupeesToPaise(input.rateCutAmount, { allowEmpty: true, fieldName: 'Silver rate cut amount' });
  const rateRes = parseRateToScaled(input.ratePerGram, { allowEmpty: true, fieldName: 'Rate per gram' });
  const makingRes = parseRupeesToPaise(input.makingAmount, { allowEmpty: true, fieldName: 'Making charges' });
  const pieceRes = parseRupeesToPaise(input.pieceAmount, { allowEmpty: true, fieldName: 'Per-piece amount' });
  const courierRes = parseRupeesToPaise(input.courierAmount, { allowEmpty: true, fieldName: 'Courier charges' });

  const firstErr = [totalRes, pricedRes, rcAmtRes, rateRes, makingRes, pieceRes, courierRes].find((r) => !r.ok);
  const totalPaise = totalRes.ok ? totalRes.value : 0n;
  const pricedPaise = pricedRes.ok ? pricedRes.value : 0n;
  const rateCutPaise = rcAmtRes.ok ? rcAmtRes.value : 0n;
  const rateScaled = rateRes.ok ? rateRes.value : 0n;
  const makingPaise = makingRes.ok ? makingRes.value : 0n;
  const piecePaise = pieceRes.ok ? pieceRes.value : 0n;
  const courierPaise = courierRes.ok ? courierRes.value : 0n;

  let rateCutWeightMg = 0n;
  if (rateCutPaise > 0n) {
    if (rateScaled <= 0n) {
      return {
        ok: false,
        error: 'Enter a positive agreed rate per fine gram for the silver rate cut.',
        totalPaise, pricedPaise, rateCutPaise, rateScaled, rateCutWeightMg: 0n, makingPaise, piecePaise, courierPaise,
        splitSumPaise: pricedPaise + rateCutPaise + makingPaise + piecePaise + courierPaise,
        diffPaise: totalPaise - (pricedPaise + rateCutPaise + makingPaise + piecePaise + courierPaise),
      };
    }
    rateCutWeightMg = computeRateCutFineMg(rateCutPaise, rateScaled);
    if (rateCutWeightMg <= 0n) {
      return {
        ok: false,
        error: 'Rate cut weight must be at least 0.001 g.',
        totalPaise, pricedPaise, rateCutPaise, rateScaled, rateCutWeightMg: 0n, makingPaise, piecePaise, courierPaise,
        splitSumPaise: pricedPaise + rateCutPaise + makingPaise + piecePaise + courierPaise,
        diffPaise: totalPaise - (pricedPaise + rateCutPaise + makingPaise + piecePaise + courierPaise),
      };
    }
  }

  const splitSumPaise = pricedPaise + rateCutPaise + makingPaise + piecePaise + courierPaise;
  const diffPaise = totalPaise - splitSumPaise;

  if (firstErr) {
    return {
      ok: false,
      error: firstErr.error,
      totalPaise, pricedPaise, rateCutPaise, rateScaled, rateCutWeightMg, makingPaise, piecePaise, courierPaise,
      splitSumPaise, diffPaise,
    };
  }
  if (totalPaise <= 0n) {
    return {
      ok: false,
      error: 'Enter a positive payment amount.',
      totalPaise, pricedPaise, rateCutPaise, rateScaled, rateCutWeightMg, makingPaise, piecePaise, courierPaise,
      splitSumPaise, diffPaise,
    };
  }
  if (diffPaise !== 0n) {
    return {
      ok: false,
      error: 'Split total must equal the entered payment amount exactly (Difference ₹0.00).',
      totalPaise, pricedPaise, rateCutPaise, rateScaled, rateCutWeightMg, makingPaise, piecePaise, courierPaise,
      splitSumPaise, diffPaise,
    };
  }

  return {
    ok: true,
    totalPaise, pricedPaise, rateCutPaise, rateScaled, rateCutWeightMg, makingPaise, piecePaise, courierPaise,
    splitSumPaise, diffPaise,
  };
}

export { isValidDateStr };

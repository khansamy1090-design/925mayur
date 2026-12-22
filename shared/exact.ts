/**
 * Exact integer-scaled decimal arithmetic for Silverdesk.
 * ZERO binary floating-point arithmetic is used for money, weights, purity, or rates.
 *
 * Units:
 * - Weights: integer milligrams (mg), scale 10^3 (1 g = 1000n mg)
 * - Purity: integer milli-percent (mPct), scale 10^3 (100% = 100000n mPct)
 * - Money: integer paise, scale 10^2 (₹1 = 100n paise)
 * - Rates (₹/g): integer micro-rupees/g (scale 10^4, ₹1 = 10000n) internally, so ₹77.25 = 772500n
 */

export const MG_SCALE = 1000n;
export const PURITY_SCALE = 1000n; // 100.000% = 100000n
export const PURITY_DIVISOR = 100000n; // 100 * 1000
export const PAISE_SCALE = 100n;
export const RATE_SCALE = 10000n; // up to 4 decimals for rates, e.g. ₹125.0000/g

export interface ParseResult {
  ok: boolean;
  value: bigint;
  error?: string;
}

/** Deterministic commercial half-up rounding (away from zero on exact .5 tie). */
export function divRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator === 0n) {
    throw new Error('Division by zero in exact arithmetic');
  }
  const neg = (numerator < 0n) !== (denominator < 0n);
  const absNum = numerator < 0n ? -numerator : numerator;
  const absDen = denominator < 0n ? -denominator : denominator;
  const q = (absNum * 2n + absDen) / (absDen * 2n);
  return neg && q !== 0n ? -q : q;
}

/**
 * Strictly parse a decimal string into a scaled BigInt.
 * Rejects non-finite values, extra precision beyond maxDecimals, scientific notation, and currency formatting.
 */
export function parseScaledDecimal(
  raw: string | number | null | undefined,
  maxDecimals: number,
  options: { allowNegative?: boolean; allowEmpty?: boolean; fieldName?: string } = {}
): ParseResult {
  const name = options.fieldName || 'Value';
  if (raw === null || raw === undefined) {
    if (options.allowEmpty) return { ok: true, value: 0n };
    return { ok: false, value: 0n, error: `${name} is required.` };
  }
  const str = String(raw).trim();
  if (str === '') {
    if (options.allowEmpty) return { ok: true, value: 0n };
    return { ok: false, value: 0n, error: `${name} is required.` };
  }
  if (!/^-?\d+(\.\d+)?$/.test(str)) {
    return { ok: false, value: 0n, error: `${name} must be a plain decimal number.` };
  }
  const negative = str.startsWith('-');
  if (negative && !options.allowNegative) {
    return { ok: false, value: 0n, error: `${name} cannot be negative.` };
  }
  const unsigned = negative ? str.slice(1) : str;
  const [intPart, fracPart = ''] = unsigned.split('.');
  if (fracPart.length > maxDecimals) {
    return {
      ok: false,
      value: 0n,
      error: `${name} supports at most ${maxDecimals} decimal ${maxDecimals === 1 ? 'place' : 'places'}.`,
    };
  }
  const paddedFrac = fracPart.padEnd(maxDecimals, '0');
  const combined = BigInt(intPart + paddedFrac);
  const value = negative && combined !== 0n ? -combined : combined;
  return { ok: true, value };
}

export function parseGramsToMg(raw: string | number | null | undefined, options?: { allowNegative?: boolean; allowEmpty?: boolean; fieldName?: string }): ParseResult {
  return parseScaledDecimal(raw, 3, { fieldName: 'Weight (g)', ...options });
}

export function parsePurityToMilli(raw: string | number | null | undefined, options?: { allowEmpty?: boolean; fieldName?: string }): ParseResult {
  const res = parseScaledDecimal(raw, 3, { fieldName: 'Purity (%)', allowNegative: false, allowEmpty: options?.allowEmpty });
  if (!res.ok) return res;
  if (options?.allowEmpty && (raw === null || raw === undefined || String(raw).trim() === '')) {
    return { ok: true, value: PURITY_DIVISOR }; // default 100%
  }
  if (res.value <= 0n || res.value > PURITY_DIVISOR) {
    return { ok: false, value: 0n, error: 'Purity must be greater than 0 and at most 100%.' };
  }
  return res;
}

export function parseRupeesToPaise(raw: string | number | null | undefined, options?: { allowNegative?: boolean; allowEmpty?: boolean; fieldName?: string }): ParseResult {
  return parseScaledDecimal(raw, 2, { fieldName: 'Amount (₹)', ...options });
}

export function parseRateToScaled(raw: string | number | null | undefined, options?: { allowEmpty?: boolean; fieldName?: string }): ParseResult {
  return parseScaledDecimal(raw, 4, { fieldName: 'Rate (₹/g)', allowNegative: false, ...options });
}

export function parsePositiveInt(raw: string | number | null | undefined, fieldName = 'Quantity'): { ok: boolean; value: number; error?: string } {
  if (raw === null || raw === undefined || String(raw).trim() === '') {
    return { ok: false, value: 0, error: `${fieldName} is required.` };
  }
  const str = String(raw).trim();
  if (!/^\d+$/.test(str)) {
    return { ok: false, value: 0, error: `${fieldName} must be a positive whole number.` };
  }
  const n = Number(str);
  if (!Number.isSafeInteger(n) || n <= 0) {
    return { ok: false, value: 0, error: `${fieldName} must be a positive whole number.` };
  }
  return { ok: true, value: n };
}

/** Convert scaled BigInt back to plain canonical decimal string (no grouping, no symbol). */
export function scaledToPlainString(val: bigint, decimals: number, trimTrailingZeros = false): string {
  const neg = val < 0n;
  const abs = neg ? -val : val;
  const str = abs.toString().padStart(decimals + 1, '0');
  const intPart = str.slice(0, str.length - decimals) || '0';
  if (decimals === 0) return (neg ? '-' : '') + intPart;
  let fracPart = str.slice(str.length - decimals);
  if (trimTrailingZeros) {
    fracPart = fracPart.replace(/0+$/, '');
  }
  return (neg ? '-' : '') + (fracPart ? `${intPart}.${fracPart}` : intPart);
}

export function mgToString(mg: bigint): string {
  return scaledToPlainString(mg, 3, false);
}

export function paiseToPlainString(paise: bigint): string {
  return scaledToPlainString(paise, 2, true);
}

export function paiseToFixed2String(paise: bigint): string {
  return scaledToPlainString(paise, 2, false);
}

export function rateToPlainString(rateScaled: bigint): string {
  return scaledToPlainString(rateScaled, 4, true);
}

export function purityToPlainString(purityMilli: bigint): string {
  return scaledToPlainString(purityMilli, 3, true);
}

/** Indian digit grouping (en-IN) for integer string like "1234567" -> "12,34,567" */
export function formatIndianInt(digits: string): string {
  if (digits.length <= 3) return digits;
  const last3 = digits.slice(-3);
  const rest = digits.slice(0, -3);
  const grouped = rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${grouped},${last3}`;
}

/** Format paise as ₹ with en-IN grouping: no decimals for exact whole rupees, two decimals otherwise. */
export function formatINR(paise: bigint | string, opts?: { showPlus?: boolean; symbol?: boolean }): string {
  const p = typeof paise === 'string' ? BigInt(paise || '0') : paise;
  const neg = p < 0n;
  const abs = neg ? -p : p;
  const rupees = abs / 100n;
  const rem = abs % 100n;
  const prefix = neg ? '-' : opts?.showPlus && p > 0n ? '+' : '';
  const sym = opts?.symbol === false ? '' : '₹';
  const intStr = formatIndianInt(rupees.toString());
  if (rem === 0n) {
    return `${prefix}${sym}${intStr}`;
  }
  return `${prefix}${sym}${intStr}.${rem.toString().padStart(2, '0')}`;
}

/** Format rate (scaled 10^4) as ₹/g */
export function formatRatePerGram(rateScaled: bigint | string): string {
  const r = typeof rateScaled === 'string' ? BigInt(rateScaled || '0') : rateScaled;
  const abs = r < 0n ? -r : r;
  const rupees = abs / RATE_SCALE;
  const frac = (abs % RATE_SCALE).toString().padStart(4, '0').replace(/0+$/, '');
  const intStr = formatIndianInt(rupees.toString());
  const num = frac ? `${intStr}.${frac}` : intStr;
  return `${r < 0n ? '-' : ''}₹${num}/g`;
}

/** Format mg as exact 3 decimal grams with " g" suffix. */
export function formatGrams(mg: bigint | string, opts?: { showPlus?: boolean; suffix?: boolean }): string {
  const m = typeof mg === 'string' ? BigInt(mg || '0') : mg;
  const neg = m < 0n;
  const abs = neg ? -m : m;
  const g = abs / 1000n;
  const rem = abs % 1000n;
  const prefix = neg ? '-' : opts?.showPlus && m > 0n ? '+' : '';
  const intStr = formatIndianInt(g.toString());
  const suffix = opts?.suffix === false ? '' : ' g';
  return `${prefix}${intStr}.${rem.toString().padStart(3, '0')}${suffix}`;
}

export function formatPurity(purityMilli: bigint | string): string {
  const p = typeof purityMilli === 'string' ? BigInt(purityMilli || '0') : purityMilli;
  return `${scaledToPlainString(p, 3, true)}%`;
}

// ===== Core Accounting Calculations (Exact BigInt) =====

/** fine_mg = roundHalfUp(actual_mg * purity_milli / 100000) */
export function computeFineMg(actualMg: bigint, purityMilli: bigint): bigint {
  return divRoundHalfUp(actualMg * purityMilli, PURITY_DIVISOR);
}

/**
 * amount_paise = roundHalfUp(actual_mg * rate_scaled / (1000 * 100))
 * Explanation:
 * - actual_g = actual_mg / 1000
 * - rate_rupees = rate_scaled / 10000
 * - amount_rupees = (actual_mg * rate_scaled) / 10^7
 * - amount_paise = amount_rupees * 100 = (actual_mg * rate_scaled) / 10^5
 */
export function computeWeightAmountPaise(actualMg: bigint, rateScaled: bigint): bigint {
  if (actualMg <= 0n || rateScaled <= 0n) return 0n;
  return divRoundHalfUp(actualMg * rateScaled, 100000n);
}

/**
 * fine_grams_cut_mg = roundHalfUp((silver_amount_paise / 100) / (rate_scaled / 10000) * 1000)
 * = roundHalfUp(silver_amount_paise * 100000 / rate_scaled)
 */
export function computeRateCutFineMg(silverAmountPaise: bigint, rateScaled: bigint): bigint {
  if (silverAmountPaise <= 0n || rateScaled <= 0n) {
    throw new Error('Silver amount and agreed rate must be positive for a rate cut.');
  }
  return divRoundHalfUp(silverAmountPaise * 100000n, rateScaled);
}

/** piece_total_paise = qty * unit_price_paise */
export function computePieceAmountPaise(qty: number, unitPricePaise: bigint): bigint {
  return BigInt(qty) * unitPricePaise;
}

/** Safe serialization helpers */
export function toBigInt(v: bigint | string | number | null | undefined): bigint {
  if (v === null || v === undefined || v === '') return 0n;
  if (typeof v === 'bigint') return v;
  if (typeof v === 'number') return BigInt(Math.trunc(v));
  return BigInt(v);
}

/** Business Date helpers (Asia/Kolkata IST UTC+5:30) */
export function getTodayIST(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

export function getYesterdayIST(): string {
  const d = new Date(Date.now() - 24 * 60 * 60 * 1000);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

export function getMonthStartIST(dateStr?: string): string {
  const d = dateStr || getTodayIST();
  return `${d.slice(0, 7)}-01`;
}

export function isValidDateStr(str: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) return false;
  const [y, m, d] = str.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Format YYYY-MM-DD as "13 Dec 2026" */
export function formatBusinessDate(dateStr: string | null | undefined): string {
  if (!dateStr) return '—';
  const parts = dateStr.slice(0, 10).split('-');
  if (parts.length !== 3) return dateStr;
  const [y, m, d] = parts.map(Number);
  if (!m || m < 1 || m > 12) return dateStr;
  return `${d} ${MONTHS_SHORT[m - 1]} ${y}`;
}

/** Format ISO timestamp in Asia/Kolkata 12-hour time like "9:02 PM" */
export function formatISTTime(iso: string | null | undefined): string {
  if (!iso) return '';
  try {
    const dt = new Date(iso);
    if (isNaN(dt.getTime())) return '';
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    })
      .format(dt)
      .toUpperCase();
  } catch {
    return '';
  }
}

export function sanitizeFilename(name: string): string {
  return name
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 120) || 'Silverdesk-Export.pdf';
}

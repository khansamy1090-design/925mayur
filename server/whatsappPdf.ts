import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { jsPDF } from 'jspdf';
import {
  formatBusinessDate,
  formatGrams,
  formatINR,
  formatISTTime,
  formatRatePerGram,
  toBigInt,
} from '../shared/exact.ts';
import type { TransactionRecord } from '../shared/types.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FONTS_DIR = path.resolve(__dirname, '../public/fonts');

let cachedFonts: { regular: string; bold: string } | null | undefined;

function loadFontsForServer(doc: jsPDF): string {
  try {
    if (cachedFonts === undefined) {
      const regPath = path.join(FONTS_DIR, 'DejaVuSans.ttf');
      const boldPath = path.join(FONTS_DIR, 'DejaVuSans-Bold.ttf');
      if (fs.existsSync(regPath) && fs.existsSync(boldPath)) {
        cachedFonts = {
          regular: fs.readFileSync(regPath).toString('base64'),
          bold: fs.readFileSync(boldPath).toString('base64'),
        };
      } else {
        cachedFonts = null;
      }
    }
    if (!cachedFonts) return 'helvetica';
    doc.addFileToVFS('DejaVuSans.ttf', cachedFonts.regular);
    doc.addFont('DejaVuSans.ttf', 'SDFont', 'normal');
    doc.addFileToVFS('DejaVuSans-Bold.ttf', cachedFonts.bold);
    doc.addFont('DejaVuSans-Bold.ttf', 'SDFont', 'bold');
    doc.setFont('SDFont', 'normal');
    return 'SDFont';
  } catch {
    return 'helvetica';
  }
}

const PAGE_W = 210;
const PAGE_H = 297;
const MARGIN_X = 12;
const CONTENT_W = PAGE_W - MARGIN_X * 2; // 186mm
const FOOTER_H = 14;

/**
 * Server-side A4 Portrait invoice PDF generator.
 * Matches Silverdesk's exact invoice layout (18% | 7% | 13% | 14% | 14% | 18% | 16%),
 * NO Purity column, NO item code in Category, NO "Manual" packet labels,
 * exact BigInt decimal formatting, zero browser/DOM dependency.
 */
export function generateInvoicePdfBuffer(tx: TransactionRecord): { buffer: Buffer; sha256: string } {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const fontName = loadFontsForServer(doc);

  const isPurchase = tx.type === 'jewellery_purchase';
  const titleText = `${isPurchase ? 'Purchase invoice' : 'Sales invoice'} · ${tx.reference}`;
  const subText = `${formatBusinessDate(tx.businessDate)}  ·  ${formatISTTime(tx.createdAt)}  ·  ${tx.location}`;

  const drawStripe = () => {
    doc.setFillColor(36, 94, 245);
    doc.rect(0, 0, PAGE_W, 2.5, 'F');
  };

  const drawHeader = (title: string): number => {
    const y0 = 11;
    const company = tx.companySnapshot;
    const coName = (company?.companyName || '').trim() || 'My showroom';
    doc.setFont(fontName, 'bold');
    doc.setFontSize(13);
    doc.setTextColor(20, 30, 53);
    doc.text(coName, MARGIN_X, y0 + 4.5);

    doc.setFont(fontName, 'normal');
    doc.setFontSize(7.8);
    doc.setTextColor(69, 82, 105);
    let hy = y0 + 9;
    if (company?.address?.trim()) {
      const wrapped = doc.splitTextToSize(company.address.trim().replace(/\n+/g, ', '), 102);
      doc.text(wrapped, MARGIN_X, hy);
      hy += wrapped.length * 3.4;
    }
    const contactLine = [
      company?.mobile?.trim() ? `Ph: ${company.mobile.trim()}` : '',
      company?.email?.trim() || '',
      company?.gstin?.trim() ? `GSTIN: ${company.gstin.trim()}` : '',
    ]
      .filter(Boolean)
      .join('  ·  ');
    if (contactLine) {
      const wrapped = doc.splitTextToSize(contactLine, 102);
      doc.text(wrapped, MARGIN_X, hy);
      hy += wrapped.length * 3.4;
    }

    doc.setFont(fontName, 'bold');
    doc.setFontSize(12.5);
    doc.setTextColor(20, 30, 53);
    doc.text(title, PAGE_W - MARGIN_X, y0 + 5, { align: 'right' });
    doc.setFont(fontName, 'normal');
    doc.setFontSize(8);
    doc.setTextColor(104, 117, 139);
    doc.text(subText, PAGE_W - MARGIN_X, y0 + 9.5, { align: 'right' });

    const endY = Math.max(hy + 2, y0 + 17);
    doc.setDrawColor(227, 232, 240);
    doc.setLineWidth(0.35);
    doc.line(MARGIN_X, endY, PAGE_W - MARGIN_X, endY);
    return endY + 4;
  };

  drawStripe();
  let y = drawHeader(titleText);

  if (tx.isReversal) {
    doc.setFillColor(255, 240, 242);
    doc.setDrawColor(245, 194, 201);
    doc.rect(MARGIN_X, y, CONTENT_W, 8, 'FD');
    doc.setFont(fontName, 'bold');
    doc.setFontSize(8.2);
    doc.setTextColor(190, 36, 59);
    doc.text(`REVERSAL ENTRY · ${tx.reversalReason || 'Owner-authorised reversal'}`, MARGIN_X + 3, y + 5.2);
    y += 11;
  }

  if (tx.partySnapshot) {
    const p = tx.partySnapshot;
    const line1 = [p.name, p.code].filter(Boolean).join('  ·  ');
    const line2 = [p.mobile, p.city, p.gstin ? `GSTIN ${p.gstin}` : ''].filter(Boolean).join('  ·  ');
    const wrappedAddr = p.address?.trim() ? doc.splitTextToSize(p.address.trim(), CONTENT_W - 8) : [];
    const boxH = 8 + (line2 ? 4.5 : 0) + wrappedAddr.length * 3.8 + 2.5;
    doc.setFillColor(248, 250, 253);
    doc.setDrawColor(227, 232, 240);
    doc.rect(MARGIN_X, y, CONTENT_W, boxH, 'FD');
    let py = y + 5.2;
    doc.setFont(fontName, 'bold');
    doc.setFontSize(9.2);
    doc.setTextColor(20, 30, 53);
    doc.text(line1, MARGIN_X + 4, py);
    py += 4.5;
    doc.setFont(fontName, 'normal');
    doc.setFontSize(7.8);
    doc.setTextColor(69, 82, 105);
    if (line2) {
      doc.text(line2, MARGIN_X + 4, py);
      py += 4.2;
    }
    if (wrappedAddr.length > 0) {
      doc.text(wrappedAddr, MARGIN_X + 4, py);
    }
    y += boxH + 4;
  }

  const cols = [
    { label: 'Category', w: CONTENT_W * 0.18, align: 'left' as const },
    { label: 'Qty', w: CONTENT_W * 0.07, align: 'right' as const },
    { label: 'Gross', w: CONTENT_W * 0.13, align: 'right' as const },
    { label: 'Actual silver', w: CONTENT_W * 0.14, align: 'right' as const },
    { label: 'Fine silver', w: CONTENT_W * 0.14, align: 'right' as const },
    { label: 'Making charges', w: CONTENT_W * 0.18, align: 'right' as const },
    { label: 'Amount', w: CONTENT_W * 0.16, align: 'right' as const },
  ];
  const colX = (i: number) => {
    let x = MARGIN_X;
    for (let k = 0; k < i; k++) x += cols[k].w;
    return x;
  };

  const drawTableHeader = () => {
    doc.setFillColor(234, 241, 255);
    doc.setDrawColor(210, 222, 245);
    doc.rect(MARGIN_X, y, CONTENT_W, 8.2, 'FD');
    doc.setFont(fontName, 'bold');
    doc.setFontSize(7.6);
    doc.setTextColor(20, 30, 53);
    cols.forEach((c, i) => {
      const txX = c.align === 'right' ? colX(i) + c.w - 2 : colX(i) + 2;
      doc.text(c.label, txX, y + 5.3, { align: c.align });
    });
    y += 8.2;
  };

  const newPage = () => {
    doc.addPage();
    drawStripe();
    y = drawHeader(`${titleText} (cont.)`);
    drawTableHeader();
  };

  drawTableHeader();

  for (const line of tx.lines) {
    const catLabel = line.categorySnapshot || line.itemName || 'Jewellery';
    const subRows: string[] = [];
    if (line.billingMethod === 'By weight') {
      for (const p of line.packets) {
        const pName = p.presetName && p.presetName.trim() ? p.presetName.trim() : 'Packet';
        subRows.push(`${pName} · ${p.count} × ${formatGrams(p.weightEachMg)} = ${formatGrams(p.totalMg)}`);
      }
      if (line.packets.length > 0) {
        subRows.push(`Packet total ${formatGrams(line.packetTotalMg)}`);
      }
    } else {
      subRows.push(`Per piece · ${line.qty} × ${formatINR(line.unitPricePaise)} = ${formatINR(line.pieceAmountPaise)}`);
    }

    const mainRowH = 7.4;
    const subRowH = 5.0;
    const groupH = mainRowH + subRows.length * subRowH;
    if (y + Math.min(groupH, 45) > PAGE_H - FOOTER_H - 6) {
      newPage();
    }

    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(227, 232, 240);
    doc.rect(MARGIN_X, y, CONTENT_W, mainRowH, 'FD');

    doc.setFont(fontName, 'bold');
    doc.setFontSize(8);
    doc.setTextColor(20, 30, 53);
    doc.text(doc.splitTextToSize(catLabel, cols[0].w - 3)[0], colX(0) + 2, y + 4.9);

    doc.setFont(fontName, 'normal');
    doc.setFontSize(7.8);
    doc.setTextColor(40, 50, 70);
    const values =
      line.billingMethod === 'By weight'
        ? [
            String(line.qty),
            formatGrams(line.grossMg),
            formatGrams(line.actualMg),
            formatGrams(line.fineMg),
            toBigInt(line.makingRateScaled) > 0n ? formatRatePerGram(line.makingRateScaled) : '—',
            formatINR(line.lineTotalPaise),
          ]
        : [String(line.qty), '—', '—', '—', '—', formatINR(line.lineTotalPaise)];

    values.forEach((v, idx) => {
      const c = cols[idx + 1];
      if (idx === values.length - 1) {
        doc.setFont(fontName, 'bold');
        doc.setTextColor(20, 30, 53);
      }
      doc.text(v, colX(idx + 1) + c.w - 2, y + 4.9, { align: 'right' });
      doc.setFont(fontName, 'normal');
    });
    y += mainRowH;

    for (const sText of subRows) {
      if (y + subRowH > PAGE_H - FOOTER_H - 6) {
        newPage();
      }
      doc.setFillColor(246, 248, 252);
      doc.setDrawColor(235, 239, 246);
      doc.rect(MARGIN_X, y, CONTENT_W, subRowH, 'FD');
      doc.setFont(fontName, sText.startsWith('Packet total ') ? 'bold' : 'normal');
      doc.setFontSize(7.2);
      doc.setTextColor(69, 82, 105);
      doc.text(sText, MARGIN_X + 6, y + 3.5);
      y += subRowH;
    }
  }

  const notesBlockH = (tx.remarks ? 8 : 0) + (tx.companySnapshot?.invoiceNote ? 8 : 0);
  const hasWeighted = toBigInt(tx.totalActualMg) > 0n;
  const hasUnpriced = toBigInt(tx.unpricedActualMg) > 0n;
  const hasPriced = tx.lines.some((l) => l.billingMethod === 'By weight' && l.silverRateEntered);
  const isMixed = hasWeighted && hasUnpriced && hasPriced;
  const weightRed = hasWeighted && hasUnpriced && !hasPriced;
  const summaryNeededH = notesBlockH + 28 + (isMixed ? 11 : 0) + 18 + 6;
  if (y + summaryNeededH > PAGE_H - FOOTER_H) {
    doc.addPage();
    drawStripe();
    y = drawHeader(`${titleText} (cont.)`);
  }

  y += 4;
  if (tx.remarks) {
    doc.setFont(fontName, 'normal');
    doc.setFontSize(7.6);
    doc.setTextColor(69, 82, 105);
    const w = doc.splitTextToSize(`Remarks: ${tx.remarks}`, CONTENT_W);
    doc.text(w, MARGIN_X, y + 3);
    y += w.length * 3.8 + 2;
  }
  if (tx.companySnapshot?.invoiceNote) {
    doc.setFont(fontName, 'normal');
    doc.setFontSize(7.4);
    doc.setTextColor(104, 117, 139);
    const w = doc.splitTextToSize(`Note: ${tx.companySnapshot.invoiceNote}`, CONTENT_W);
    doc.text(w, MARGIN_X, y + 3);
    y += w.length * 3.6 + 2;
  }

  y += 2;
  const halfW = CONTENT_W / 2;
  const leftRows = [
    ['Gross weight', formatGrams(tx.grossMg)],
    ['Packet weight', formatGrams(tx.packetTotalMg)],
    ['Fine silver', formatGrams(tx.fineMg)],
  ];
  const rightRows = [
    ['Silver amount', formatINR(tx.silverAmountPaise)],
    ['Making charges', formatINR(tx.makingChargesPaise)],
    ['Per-piece amount', formatINR(tx.pieceAmountPaise)],
  ];
  doc.setFillColor(250, 251, 253);
  doc.setDrawColor(227, 232, 240);
  doc.rect(MARGIN_X, y, CONTENT_W, 22, 'FD');
  doc.line(MARGIN_X + halfW, y, MARGIN_X + halfW, y + 22);

  doc.setFontSize(8);
  leftRows.forEach(([k, v], i) => {
    const ry = y + 6 + i * 6.2;
    doc.setFont(fontName, 'normal');
    doc.setTextColor(104, 117, 139);
    doc.text(k, MARGIN_X + 4, ry);
    doc.setFont(fontName, 'bold');
    doc.setTextColor(20, 30, 53);
    doc.text(v, MARGIN_X + halfW - 4, ry, { align: 'right' });
  });
  rightRows.forEach(([k, v], i) => {
    const ry = y + 6 + i * 6.2;
    doc.setFont(fontName, 'normal');
    doc.setTextColor(104, 117, 139);
    doc.text(k, MARGIN_X + halfW + 4, ry);
    doc.setFont(fontName, 'bold');
    doc.setTextColor(20, 30, 53);
    doc.text(v, MARGIN_X + CONTENT_W - 4, ry, { align: 'right' });
  });
  y += 22;

  if (isMixed) {
    doc.setFillColor(255, 237, 240);
    doc.setDrawColor(200, 32, 52);
    doc.rect(MARGIN_X, y, CONTENT_W, 9, 'FD');
    doc.setFont(fontName, 'bold');
    doc.setFontSize(8);
    doc.setTextColor(200, 32, 52);
    doc.text(
      `Silver billed by weight: ${formatGrams(tx.unpricedActualMg)} actual  ·  ${formatGrams(tx.unpricedFineMg)} fine due`,
      MARGIN_X + 4,
      y + 5.8
    );
    y += 9;
  }

  y += 1.5;
  const bandH = 16;
  if (weightRed) {
    doc.setFillColor(255, 237, 240);
    doc.setDrawColor(200, 32, 52);
  } else {
    doc.setFillColor(246, 248, 251);
    doc.setDrawColor(210, 218, 230);
  }
  doc.rect(MARGIN_X, y, halfW, bandH, 'FD');
  doc.setDrawColor(weightRed ? 200 : 140, weightRed ? 32 : 152, weightRed ? 52 : 173);
  doc.setLineWidth(0.9);
  doc.line(MARGIN_X, y, MARGIN_X + halfW, y);
  doc.setFont(fontName, 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(weightRed ? 200 : 69, weightRed ? 32 : 82, weightRed ? 52 : 105);
  doc.text('Total silver weight', MARGIN_X + 4, y + 5.2);
  doc.setFont(fontName, 'bold');
  doc.setFontSize(13.5);
  doc.setTextColor(weightRed ? 200 : 20, weightRed ? 32 : 30, weightRed ? 52 : 53);
  doc.text(formatGrams(tx.totalActualMg), MARGIN_X + halfW - 4, y + 12.2, { align: 'right' });

  doc.setFillColor(255, 237, 240);
  doc.setDrawColor(200, 32, 52);
  doc.setLineWidth(0.35);
  doc.rect(MARGIN_X + halfW, y, halfW, bandH, 'FD');
  doc.setLineWidth(0.9);
  doc.line(MARGIN_X + halfW, y, MARGIN_X + CONTENT_W, y);
  doc.setFont(fontName, 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(200, 32, 52);
  doc.text('Total amount', MARGIN_X + halfW + 4, y + 5.2);
  doc.setFont(fontName, 'bold');
  doc.setFontSize(13.5);
  doc.text(formatINR(tx.totalAmountPaise), MARGIN_X + CONTENT_W - 4, y + 12.2, { align: 'right' });

  const totalPages = doc.getNumberOfPages();
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.setDrawColor(227, 232, 240);
    doc.setLineWidth(0.25);
    doc.line(MARGIN_X, PAGE_H - 11, PAGE_W - MARGIN_X, PAGE_H - 11);
    doc.setFont(fontName, 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(104, 117, 139);
    doc.text('Silverdesk', MARGIN_X, PAGE_H - 6.5);
    doc.text(`Page ${i} of ${totalPages}`, PAGE_W - MARGIN_X, PAGE_H - 6.5, { align: 'right' });
  }

  const createdDt = new Date(tx.createdAt);
  if (!Number.isNaN(createdDt.getTime())) {
    doc.setCreationDate(createdDt);
  }
  const arr = doc.output('arraybuffer');
  const buffer = Buffer.from(arr);
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  return { buffer, sha256 };
}

/** Deterministic content hash of an immutable invoice record for signed URL version verification. */
export function computeInvoiceVersionHash(tx: TransactionRecord): string {
  const canonical = {
    id: tx.id,
    reference: tx.reference,
    type: tx.type,
    businessDate: tx.businessDate,
    createdAt: tx.createdAt,
    location: tx.location,
    partyId: tx.partyId,
    partySnapshot: tx.partySnapshot,
    companySnapshot: tx.companySnapshot,
    remarks: tx.remarks,
    totalAmountPaise: tx.totalAmountPaise,
    silverAmountPaise: tx.silverAmountPaise,
    makingChargesPaise: tx.makingChargesPaise,
    pieceAmountPaise: tx.pieceAmountPaise,
    grossMg: tx.grossMg,
    packetTotalMg: tx.packetTotalMg,
    totalActualMg: tx.totalActualMg,
    fineMg: tx.fineMg,
    unpricedFineMg: tx.unpricedFineMg,
    isReversal: tx.isReversal,
    lines: tx.lines,
  };
  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

// ===== Signed 30-minute HTTPS PDF URL Tokens =====

export const PDF_URL_TTL_SECONDS = 30 * 60; // Strictly 30 minutes
export const INVOICE_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

export interface PdfTokenClaims {
  t: string; // tenantId
  m: 'test' | 'live'; // mode / environment
  i: string; // invoiceId (matches INVOICE_ID_PATTERN)
  s: string; // sha256 prefix (first 16 hex chars of PDF digest)
  exp: number; // Unix seconds expiry
}

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

function base64UrlDecode(input: string): Buffer {
  return Buffer.from(input, 'base64url');
}

function signHmac(data: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(data).digest('base64url');
}

function isBlockedIpOrLoopbackHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h === '0.0.0.0' || h === '::1' || h.endsWith('.localhost') || h.endsWith('.local')) {
    return true;
  }
  // Block private/link-local IPv4 ranges & metadata IPs
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }
  return false;
}

export function isAllowlistedHttpsUrl(rawUrl: string, allowedHosts: string[]): { ok: boolean; url?: URL; error?: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, error: 'Invalid URL.' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'URL must use HTTPS.' };
  }
  const host = parsed.hostname.toLowerCase();
  if (isBlockedIpOrLoopbackHost(host)) {
    return { ok: false, error: 'Loopback, private, or metadata hosts are not allowed.' };
  }
  const normalizedAllowed = allowedHosts.map((h) => h.trim().toLowerCase()).filter(Boolean);
  if (normalizedAllowed.length === 0 || !normalizedAllowed.includes(host)) {
    return { ok: false, error: `Host "${host}" is not in the allowlist.` };
  }
  return { ok: true, url: parsed };
}

export function createSignedInvoicePdfUrl(params: {
  tenantId: string;
  mode: 'test' | 'live';
  invoiceId: string;
  pdfSha256: string;
  signingSecret: string;
  baseUrl: string;
  allowedHosts: string[];
  nowMs?: number;
  ttlSeconds?: number;
}): { ok: true; pdfUrl: string; pdfExpiresAt: string; token: string } | { ok: false; error: string } {
  if (!INVOICE_ID_PATTERN.test(params.invoiceId)) {
    return { ok: false, error: 'invoice_id must contain only letters, digits, underscore, or hyphen.' };
  }
  if (!params.signingSecret || params.signingSecret.length < 16) {
    return { ok: false, error: 'WHATSAPP_PDF_SIGNING_SECRET is not configured (minimum 16 characters).' };
  }
  const ttl = Math.min(Math.max(1, params.ttlSeconds ?? PDF_URL_TTL_SECONDS), PDF_URL_TTL_SECONDS);
  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
  const expSec = nowSec + ttl;

  const claims: PdfTokenClaims = {
    t: params.tenantId,
    m: params.mode,
    i: params.invoiceId,
    s: params.pdfSha256.slice(0, 16),
    exp: expSec,
  };
  const payloadB64 = base64UrlEncode(JSON.stringify(claims));
  const sig = signHmac(payloadB64, params.signingSecret);
  const token = `${payloadB64}.${sig}`;

  const cleanBase = params.baseUrl.replace(/\/+$/, '');
  const candidateUrl = `${cleanBase}/api/whatsapp/pdf/${encodeURIComponent(params.invoiceId)}?token=${encodeURIComponent(token)}`;
  const hostCheck = isAllowlistedHttpsUrl(candidateUrl, params.allowedHosts);
  if (!hostCheck.ok) {
    return { ok: false, error: hostCheck.error || 'PDF URL failed HTTPS allowlist check.' };
  }

  return {
    ok: true,
    pdfUrl: hostCheck.url!.toString(),
    pdfExpiresAt: new Date(expSec * 1000).toISOString(),
    token,
  };
}

export function verifySignedInvoicePdfToken(params: {
  invoiceId: string;
  token: string;
  signingSecret: string;
  nowMs?: number;
}): { ok: true; claims: PdfTokenClaims } | { ok: false; error: string } {
  if (!INVOICE_ID_PATTERN.test(params.invoiceId)) {
    return { ok: false, error: 'Invalid invoice identifier.' };
  }
  if (!params.signingSecret || params.signingSecret.length < 16) {
    return { ok: false, error: 'PDF signing secret not configured.' };
  }
  const parts = String(params.token || '').split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { ok: false, error: 'Malformed token.' };
  }
  const [payloadB64, providedSig] = parts;
  const expectedSig = signHmac(payloadB64, params.signingSecret);
  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, error: 'Invalid token signature.' };
  }

  let claims: PdfTokenClaims;
  try {
    claims = JSON.parse(base64UrlDecode(payloadB64).toString('utf8')) as PdfTokenClaims;
  } catch {
    return { ok: false, error: 'Invalid token payload.' };
  }

  if (
    !claims ||
    typeof claims.t !== 'string' ||
    (claims.m !== 'test' && claims.m !== 'live') ||
    typeof claims.i !== 'string' ||
    typeof claims.s !== 'string' ||
    !Number.isInteger(claims.exp)
  ) {
    return { ok: false, error: 'Invalid token claims.' };
  }

  if (claims.i !== params.invoiceId) {
    return { ok: false, error: 'Token does not match requested invoice.' };
  }

  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
  if (claims.exp <= nowSec) {
    return { ok: false, error: 'Signed PDF URL has expired.' };
  }
  if (claims.exp - nowSec > PDF_URL_TTL_SECONDS + 60) {
    return { ok: false, error: 'Signed PDF token lifetime exceeds permitted limit.' };
  }

  return { ok: true, claims };
}

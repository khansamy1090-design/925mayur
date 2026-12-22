import { jsPDF } from 'jspdf';
import {
  divRoundHalfUp,
  formatBusinessDate,
  formatGrams,
  formatINR,
  formatISTTime,
  formatPurity,
  formatRatePerGram,
  sanitizeFilename,
  toBigInt,
} from '../../shared/exact.ts';
import { TRANSACTION_META } from '../../shared/constants.ts';
import type { CompanyProfile, CompanySnapshot, PartyBalanceBreakdown, TransactionRecord } from '../../shared/types.ts';

let fontsCache: { regular: string; bold: string } | null = null;
let diamondPngCache: string | null = null;

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function ensureFonts(doc: jsPDF): Promise<string> {
  try {
    if (!fontsCache) {
      const [regRes, boldRes] = await Promise.all([
        fetch('/fonts/DejaVuSans.ttf'),
        fetch('/fonts/DejaVuSans-Bold.ttf'),
      ]);
      if (!regRes.ok || !boldRes.ok) return 'helvetica';
      const [regBuf, boldBuf] = await Promise.all([regRes.arrayBuffer(), boldRes.arrayBuffer()]);
      fontsCache = {
        regular: arrayBufferToBase64(regBuf),
        bold: arrayBufferToBase64(boldBuf),
      };
    }
    doc.addFileToVFS('DejaVuSans.ttf', fontsCache.regular);
    doc.addFont('DejaVuSans.ttf', 'SDFont', 'normal');
    doc.addFileToVFS('DejaVuSans-Bold.ttf', fontsCache.bold);
    doc.addFont('DejaVuSans-Bold.ttf', 'SDFont', 'bold');
    doc.setFont('SDFont', 'normal');
    return 'SDFont';
  } catch {
    return 'helvetica';
  }
}

async function getDiamondPngDataUrl(): Promise<string | null> {
  if (diamondPngCache) return diamondPngCache;
  try {
    const svg = `<svg width="220" height="220" viewBox="0 0 44 44" xmlns="http://www.w3.org/2000/svg"><g fill-rule="evenodd">
<path d="M1 15.4 10.3 4h10L11 15.4z" fill="#3b7aff"/>
<path d="M14 15.4 22.5 4h10L24 15.4z" fill="#669aff"/>
<path d="M27 15.4 34.2 5.7 43 15.4z" fill="#235aff"/>
<path d="M1 17.6h10.2L20.8 40z" fill="#2256ec"/>
<path d="M13.8 17.6H30L22 39z" fill="#1652f2"/>
<path d="M32.7 17.6H43L23 40z" fill="#4b87ff"/>
</g></svg>`;
    const img = new Image();
    const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = (e) => reject(e);
      img.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = 220;
    canvas.height = 220;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, 220, 220);
    diamondPngCache = canvas.toDataURL('image/png');
    return diamondPngCache;
  } catch {
    return null;
  }
}

async function resolveLogoImage(dataUrl: string | null | undefined): Promise<{ src: string; fmt: 'PNG' | 'JPEG' | 'WEBP' } | null> {
  if (dataUrl && /^data:image\/(png|jpeg|webp);base64,/i.test(dataUrl)) {
    const fmt = dataUrl.includes('image/jpeg') ? 'JPEG' : dataUrl.includes('image/webp') ? 'WEBP' : 'PNG';
    return { src: dataUrl, fmt };
  }
  const diamond = await getDiamondPngDataUrl();
  if (diamond) return { src: diamond, fmt: 'PNG' };
  return null;
}

const PAGE_W = 210;
const PAGE_H = 297;
const MARGIN_X = 12;
const CONTENT_W = PAGE_W - MARGIN_X * 2; // 186mm
const FOOTER_H = 14;

function drawWatermarkAndStripe(doc: jsPDF, logo: { src: string; fmt: 'PNG' | 'JPEG' | 'WEBP' } | null) {
  // Thin blue top stripe
  doc.setFillColor(36, 94, 245);
  doc.rect(0, 0, PAGE_W, 2.5, 'F');

  // Centred watermark at ~4.4% opacity
  if (logo) {
    try {
      const anyDoc = doc as any;
      if (anyDoc.GState) {
        doc.saveGraphicsState();
        doc.setGState(new anyDoc.GState({ opacity: 0.044 }));
        doc.addImage(logo.src, logo.fmt, (PAGE_W - 88) / 2, (PAGE_H - 88) / 2, 88, 88, undefined, 'FAST');
        doc.restoreGraphicsState();
      }
    } catch {
      // Skip watermark if renderer lacks GState
    }
  }
}

function drawCompanyHeader(
  doc: jsPDF,
  fontName: string,
  company: Partial<CompanySnapshot & CompanyProfile>,
  logo: { src: string; fmt: 'PNG' | 'JPEG' | 'WEBP' } | null,
  rightTitle: string,
  rightSubtitle?: string
): number {
  let y = 11;
  let textX = MARGIN_X;
  if (logo) {
    try {
      doc.addImage(logo.src, logo.fmt, MARGIN_X, y, 13, 13, undefined, 'FAST');
      textX = MARGIN_X + 16;
    } catch {
      textX = MARGIN_X;
    }
  }

  doc.setFont(fontName, 'bold');
  doc.setFontSize(13);
  doc.setTextColor(20, 30, 53);
  const coName = (company.companyName || '').trim() || 'My showroom';
  doc.text(coName, textX, y + 4.5);

  doc.setFont(fontName, 'normal');
  doc.setFontSize(7.8);
  doc.setTextColor(69, 82, 105);
  const metaParts: string[] = [];
  if (company.address?.trim()) metaParts.push(company.address.trim().replace(/\n+/g, ', '));
  const contactLine = [
    company.mobile?.trim() ? `Ph: ${company.mobile.trim()}` : '',
    company.email?.trim() || '',
    company.gstin?.trim() ? `GSTIN: ${company.gstin.trim()}` : '',
  ]
    .filter(Boolean)
    .join('  ·  ');
  let hy = y + 9;
  if (metaParts[0]) {
    const wrapped = doc.splitTextToSize(metaParts[0], 102);
    doc.text(wrapped, textX, hy);
    hy += wrapped.length * 3.4;
  }
  if (contactLine) {
    const wrapped = doc.splitTextToSize(contactLine, 102);
    doc.text(wrapped, textX, hy);
    hy += wrapped.length * 3.4;
  }

  // Right-side title
  doc.setFont(fontName, 'bold');
  doc.setFontSize(12.5);
  doc.setTextColor(20, 30, 53);
  doc.text(rightTitle, PAGE_W - MARGIN_X, y + 5, { align: 'right' });
  if (rightSubtitle) {
    doc.setFont(fontName, 'normal');
    doc.setFontSize(8);
    doc.setTextColor(104, 117, 139);
    doc.text(rightSubtitle, PAGE_W - MARGIN_X, y + 9.5, { align: 'right' });
  }

  const endY = Math.max(hy + 2, y + 17);
  doc.setDrawColor(227, 232, 240);
  doc.setLineWidth(0.35);
  doc.line(MARGIN_X, endY, PAGE_W - MARGIN_X, endY);
  return endY + 4;
}

function addFooters(doc: jsPDF, fontName: string) {
  const total = doc.getNumberOfPages();
  for (let i = 1; i <= total; i++) {
    doc.setPage(i);
    doc.setDrawColor(227, 232, 240);
    doc.setLineWidth(0.25);
    doc.line(MARGIN_X, PAGE_H - 11, PAGE_W - MARGIN_X, PAGE_H - 11);
    doc.setFont(fontName, 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(104, 117, 139);
    doc.text('Silverdesk', MARGIN_X, PAGE_H - 6.5);
    doc.text(`Page ${i} of ${total}`, PAGE_W - MARGIN_X, PAGE_H - 6.5, { align: 'right' });
  }
}

function saveDoc(doc: jsPDF, filename: string) {
  doc.save(sanitizeFilename(filename));
}

/**
 * Purchase or Sales Invoice A4 Portrait PDF (Section 11 exact spec):
 * Proportions: 18% | 7% | 13% | 14% | 14% | 18% | 16%
 * NO Purity column! NO item code in Category! NO "Manual" in packets!
 */
export async function downloadTransactionPDF(
  tx: TransactionRecord,
  afterBalance?: PartyBalanceBreakdown
) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const fontName = await ensureFonts(doc);
  const logo = await resolveLogoImage(tx.companySnapshot?.logoDataUrl);

  const isInvoice = tx.type === 'jewellery_purchase' || tx.type === 'jewellery_sale';
  const titleText =
    tx.type === 'jewellery_purchase'
      ? `Purchase invoice · ${tx.reference}`
      : tx.type === 'jewellery_sale'
      ? `Sales invoice · ${tx.reference}`
      : `${TRANSACTION_META[tx.type].meaning} · ${tx.reference}`;
  const subText = `${formatBusinessDate(tx.businessDate)}  ·  ${formatISTTime(tx.createdAt)}  ·  ${tx.location}`;

  drawWatermarkAndStripe(doc, logo);
  let y = drawCompanyHeader(doc, fontName, tx.companySnapshot, logo, titleText, subText);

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

  // Party block (omit missing fields, placeholders, and empty separators)
  if (tx.partySnapshot) {
    doc.setFillColor(248, 250, 253);
    doc.setDrawColor(227, 232, 240);
    const p = tx.partySnapshot;
    const line1 = [p.name, p.code].filter(Boolean).join('  ·  ');
    const line2 = [p.mobile, p.city, p.gstin ? `GSTIN ${p.gstin}` : ''].filter(Boolean).join('  ·  ');
    const line3 = p.address?.trim() || '';
    const wrappedAddr = line3 ? doc.splitTextToSize(line3, CONTENT_W - 8) : [];
    const boxH = 8 + (line2 ? 4.5 : 0) + wrappedAddr.length * 3.8 + 2.5;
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

  if (isInvoice) {
    // Exact proportions: 18% | 7% | 13% | 14% | 14% | 18% | 16%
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
      drawWatermarkAndStripe(doc, logo);
      y = drawCompanyHeader(doc, fontName, tx.companySnapshot, logo, `${titleText} (cont.)`, subText);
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

      // Keep category with its packet lines whenever it fits on one page
      if (y + Math.min(groupH, 45) > PAGE_H - FOOTER_H - 6) {
        newPage();
      }

      // Main line row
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

      // Indented softly shaded packet / per-piece lines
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

    // Reserve space for remarks + breakdown + final totals band kept TOGETHER on last page
    const notesBlockH =
      (tx.remarks ? 8 : 0) + (tx.companySnapshot?.invoiceNote ? 8 : 0);
    const hasWeighted = toBigInt(tx.totalActualMg) > 0n;
    const hasUnpriced = toBigInt(tx.unpricedActualMg) > 0n;
    const hasPriced = tx.lines.some((l) => l.billingMethod === 'By weight' && l.silverRateEntered);
    const isMixed = hasWeighted && hasUnpriced && hasPriced;
    const weightRed = hasWeighted && hasUnpriced && !hasPriced;

    const summaryNeededH = notesBlockH + 28 + (isMixed ? 11 : 0) + 18 + 6;
    if (y + summaryNeededH > PAGE_H - FOOTER_H) {
      doc.addPage();
      drawWatermarkAndStripe(doc, logo);
      y = drawCompanyHeader(doc, fontName, tx.companySnapshot, logo, `${titleText} (cont.)`, subText);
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
    // Two-column breakdown box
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

    // Final TWO total cells side by side — NEVER split across pages!
    y += 1.5;
    const bandH = 16;
    // Left cell: Total silver weight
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

    // Right cell: Total amount (ALWAYS red #c82034 on #ffedf0!)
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

    addFooters(doc, fontName);
    const fn = `${tx.type === 'jewellery_purchase' ? 'Purchase-invoice' : 'Sales-invoice'}-${tx.reference}.pdf`;
    saveDoc(doc, fn);
    return;
  }

  // Receipt for Payment, Advance, Return, or Expense (Description | Details)
  const rows: [string, string][] = [
    ['Transaction', TRANSACTION_META[tx.type].meaning],
    ['Reference', tx.reference],
    ['Date & Time', subText],
    ['Location', tx.location],
  ];
  if (tx.partySnapshot) rows.push(['Customer / Party', `${tx.partySnapshot.name} (${tx.partySnapshot.code})`]);
  if (tx.reasonForExpense) rows.push(['Reason for expense', tx.reasonForExpense]);
  if (tx.paymentMode) rows.push(['Payment mode', tx.paymentMode]);
  if (toBigInt(tx.grossMg) > 0n) rows.push(['Gross silver', formatGrams(tx.grossMg)]);
  if (toBigInt(tx.grossMg) > 0n && toBigInt(tx.fineMg) > 0n) {
    rows.push(['Purity / touch', formatPurity(divRoundHalfUp(toBigInt(tx.fineMg) * 100000n, toBigInt(tx.grossMg)))]);
  }
  if (toBigInt(tx.fineMg) > 0n) rows.push(['Fine silver', formatGrams(tx.fineMg)]);
  if (toBigInt(tx.rateCutWeightMg) > 0n) {
    rows.push(['Rate cut rate', formatRatePerGram(tx.rateCutRateScaled)]);
    rows.push(['Rate cut weight', formatGrams(tx.rateCutWeightMg)]);
  }
  if (toBigInt(tx.pricedSilverPaidPaise) > 0n) rows.push(['Priced silver (₹)', formatINR(tx.pricedSilverPaidPaise)]);
  if (toBigInt(tx.rateCutAmountPaise) > 0n) rows.push(['Rate cut amount', formatINR(tx.rateCutAmountPaise)]);
  if (toBigInt(tx.makingChargesPaise) > 0n) rows.push(['Making charges', formatINR(tx.makingChargesPaise)]);
  if (toBigInt(tx.pieceAmountPaise) > 0n) rows.push(['Per-piece amount', formatINR(tx.pieceAmountPaise)]);
  if (toBigInt(tx.courierPaise) > 0n) rows.push(['Courier charges', formatINR(tx.courierPaise)]);
  if (toBigInt(tx.physicalFineInMg) > 0n) rows.push(['Silver in (physical)', `+${formatGrams(tx.physicalFineInMg)}`]);
  if (toBigInt(tx.physicalFineOutMg) > 0n) rows.push(['Silver out (physical)', `-${formatGrams(tx.physicalFineOutMg)}`]);
  if (toBigInt(tx.cashInPaise) > 0n) rows.push(['Cash in', `+${formatINR(tx.cashInPaise)}`]);
  if (toBigInt(tx.cashOutPaise) > 0n) rows.push(['Cash out', `-${formatINR(tx.cashOutPaise)}`]);
  if (tx.remarks) rows.push(['Remarks', tx.remarks]);
  if (afterBalance) {
    rows.push(['Balance fine silver (after)', formatGrams(afterBalance.fineMg)]);
    if (toBigInt(afterBalance.silverAmountPaise) !== 0n) {
      rows.push(['Balance priced silver (after)', formatINR(afterBalance.silverAmountPaise)]);
    }
    rows.push(['Balance making (after)', formatINR(afterBalance.makingPaise)]);
    if (toBigInt(afterBalance.piecePaise) !== 0n) {
      rows.push(['Balance per-piece (after)', formatINR(afterBalance.piecePaise)]);
    }
  }

  const drawReceiptHeader = () => {
    doc.setFillColor(234, 241, 255);
    doc.setDrawColor(210, 222, 245);
    doc.rect(MARGIN_X, y, CONTENT_W, 8.2, 'FD');
    doc.setFont(fontName, 'bold');
    doc.setFontSize(8.2);
    doc.setTextColor(20, 30, 53);
    doc.text('Description', MARGIN_X + 3, y + 5.4);
    doc.text('Details', PAGE_W - MARGIN_X - 3, y + 5.4, { align: 'right' });
    y += 8.2;
  };

  drawReceiptHeader();

  for (const [k, v] of rows) {
    const wrapped = doc.splitTextToSize(v, CONTENT_W * 0.58);
    const rh = Math.max(7.2, wrapped.length * 4.2 + 3);
    if (y + rh > PAGE_H - FOOTER_H - 4) {
      doc.addPage();
      drawWatermarkAndStripe(doc, logo);
      y = drawCompanyHeader(doc, fontName, tx.companySnapshot, logo, `${titleText} (cont.)`, subText);
      drawReceiptHeader();
    }
    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(227, 232, 240);
    doc.rect(MARGIN_X, y, CONTENT_W, rh, 'FD');
    doc.setFont(fontName, 'normal');
    doc.setFontSize(8.2);
    doc.setTextColor(69, 82, 105);
    doc.text(k, MARGIN_X + 3, y + 4.8);
    doc.setFont(fontName, 'bold');
    doc.setTextColor(20, 30, 53);
    doc.text(wrapped, PAGE_W - MARGIN_X - 3, y + 4.8, { align: 'right' });
    y += rh;
  }

  addFooters(doc, fontName);
  saveDoc(doc, `${TRANSACTION_META[tx.type].meaning}-${tx.reference}.pdf`);
}

export interface TablePdfColumn {
  header: string;
  align?: 'left' | 'right';
  widthRatio?: number;
}

/**
 * Generic crisp A4 Portrait Report PDF exporter used by all 16 export views!
 */
export async function downloadTablePDF(options: {
  filename: string;
  title: string;
  subtitle?: string;
  company: CompanyProfile;
  columns: TablePdfColumn[];
  rows: string[][];
  summaryCards?: { label: string; value: string }[];
  note?: string;
}) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const fontName = await ensureFonts(doc);
  const logo = await resolveLogoImage(options.company?.logoDataUrl);

  drawWatermarkAndStripe(doc, logo);
  let y = drawCompanyHeader(doc, fontName, options.company, logo, options.title, options.subtitle);

  if (options.summaryCards && options.summaryCards.length > 0) {
    const count = options.summaryCards.length;
    const gap = 3;
    const cw = (CONTENT_W - gap * (count - 1)) / count;
    options.summaryCards.forEach((sc, i) => {
      const cx = MARGIN_X + i * (cw + gap);
      doc.setFillColor(248, 250, 253);
      doc.setDrawColor(227, 232, 240);
      doc.rect(cx, y, cw, 13, 'FD');
      doc.setFont(fontName, 'normal');
      doc.setFontSize(7.2);
      doc.setTextColor(104, 117, 139);
      doc.text(sc.label, cx + 3, y + 4.5);
      doc.setFont(fontName, 'bold');
      const valStr = String(sc.value ?? '');
      doc.setFontSize(valStr.length > 18 ? 7.4 : valStr.length > 14 ? 8.2 : 9.5);
      doc.setTextColor(20, 30, 53);
      doc.text(valStr, cx + 3, y + 10.2);
    });
    y += 17;
  }

  const totalRatio = options.columns.reduce((acc, c) => acc + (c.widthRatio || 1), 0);
  const colWidths = options.columns.map((c) => ((c.widthRatio || 1) / totalRatio) * CONTENT_W);
  const colX = (i: number) => {
    let x = MARGIN_X;
    for (let k = 0; k < i; k++) x += colWidths[k];
    return x;
  };

  const drawHeader = () => {
    doc.setFillColor(234, 241, 255);
    doc.setDrawColor(210, 222, 245);
    doc.rect(MARGIN_X, y, CONTENT_W, 8, 'FD');
    doc.setFont(fontName, 'bold');
    doc.setFontSize(7.2);
    doc.setTextColor(20, 30, 53);
    options.columns.forEach((c, i) => {
      const txX = c.align === 'right' ? colX(i) + colWidths[i] - 2 : colX(i) + 2;
      doc.text(c.header, txX, y + 5.1, { align: c.align || 'left' });
    });
    y += 8;
  };

  drawHeader();

  if (options.rows.length === 0) {
    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(227, 232, 240);
    doc.rect(MARGIN_X, y, CONTENT_W, 11, 'FD');
    doc.setFont(fontName, 'normal');
    doc.setFontSize(8);
    doc.setTextColor(104, 117, 139);
    doc.text('No records in this view.', MARGIN_X + CONTENT_W / 2, y + 6.8, { align: 'center' });
    y += 11;
  } else {
    for (const row of options.rows) {
      const wrappedCells = row.map((cell, i) => doc.splitTextToSize(String(cell ?? ''), colWidths[i] - 3.5));
      const maxLines = Math.max(...wrappedCells.map((w) => w.length), 1);
      const rh = Math.max(6.8, maxLines * 3.8 + 2.8);
      if (y + rh > PAGE_H - FOOTER_H - 4) {
        doc.addPage();
        drawWatermarkAndStripe(doc, logo);
        y = drawCompanyHeader(doc, fontName, options.company, logo, `${options.title} (cont.)`, options.subtitle);
        drawHeader();
      }
      doc.setFillColor(255, 255, 255);
      doc.setDrawColor(232, 236, 244);
      doc.rect(MARGIN_X, y, CONTENT_W, rh, 'FD');
      doc.setFont(fontName, 'normal');
      doc.setFontSize(7.4);
      doc.setTextColor(40, 50, 70);
      wrappedCells.forEach((lines, i) => {
        const align = options.columns[i].align || 'left';
        const txX = align === 'right' ? colX(i) + colWidths[i] - 2 : colX(i) + 2;
        doc.text(lines, txX, y + 4.4, { align });
      });
      y += rh;
    }
  }

  if (options.note) {
    const noteLines = doc.splitTextToSize(options.note, CONTENT_W);
    const noteH = noteLines.length * 3.8 + 6;
    if (y + noteH > PAGE_H - FOOTER_H - 4) {
      doc.addPage();
      drawWatermarkAndStripe(doc, logo);
      y = drawCompanyHeader(doc, fontName, options.company, logo, `${options.title} (cont.)`, options.subtitle);
    }
    y += 4;
    doc.setFont(fontName, 'normal');
    doc.setFontSize(7.2);
    doc.setTextColor(104, 117, 139);
    doc.text(noteLines, MARGIN_X, y + 2);
  }

  addFooters(doc, fontName);
  saveDoc(doc, options.filename);
}

export { formatPurity };

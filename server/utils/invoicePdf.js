/**
 * The one place invoice PDFs are made. Used for the email attachment and for the website's
 * Download invoice button (GET /api/bookings/:id/invoice), so both are always identical.
 * Lacquer design: a band in the car category's paint, the eight-paint strip, hairline rules,
 * and the total set in the same paint, on a white page that prints well.
 * The figures come from invoiceFormat.js, the same ones the booking emails and WhatsApp text show.
 *
 * Built with PDFKit because it shapes complex scripts (through fontkit): Gujarati and Hindi names
 * and addresses need conjuncts and vowel signs put together, which jsPDF could not do. The text is
 * set in Noto Sans, with Noto Sans Gujarati / Devanagari for the runs written in those scripts.
 * The fonts live in server/assets/fonts (SIL Open Font License, see OFL.txt there).
 */
const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');
const fontkit = require('fontkit');
const { PAINTS, PAINT_ORDER, paintFor } = require('./paints');
const { extractBookingInfo, fareLines, formatAmount, formatDate, dayLabel, numberToWordsINR } = require('./invoiceFormat');

const INK = '#111113';
const MUTED = '#6B6862';
const LINE = '#D6D2CB';
const GREEN = '#15803D';
const AMBER = '#B45309';
// Noto Sans has the rupee sign, so amounts show "₹" (the old built-in PDF fonts forced "Rs").
const rs = (n) => `₹${formatAmount(n)}`;

const STATUS_COLOR = { paid: GREEN, refunded: GREEN, due: AMBER, pending: AMBER, 'refund-due': AMBER, cancelled: MUTED };

// The layout is worked out in millimetres (as the earlier design was); PDFKit draws in points.
const MM = 72 / 25.4;
const A4 = { w: 210, h: 297 };

// ── Fonts ─────────────────────────────────────────────────
const FONT_DIR = path.join(__dirname, '..', 'assets', 'fonts');
const FONT_FILES = {
  'latin-regular': 'NotoSans_400Regular.ttf',
  'latin-bold': 'NotoSans_700Bold.ttf',
  'gujarati-regular': 'NotoSansGujarati_400Regular.ttf',
  'gujarati-bold': 'NotoSansGujarati_700Bold.ttf',
  'devanagari-regular': 'NotoSansDevanagari_400Regular.ttf',
  'devanagari-bold': 'NotoSansDevanagari_700Bold.ttf',
};
let loadedFonts = null;
/**
 * Open the fonts once, the first time an invoice is made, and share them between invoices.
 * Parsing a font (and its shaping tables) is the slow, memory-hungry part, so doing it per invoice
 * would cost time and memory on a small server. PDFKit embeds only the glyphs each invoice uses.
 */
const loadFonts = () => {
  if (!loadedFonts) {
    loadedFonts = Object.fromEntries(
      Object.entries(FONT_FILES).map(([name, file]) => [name, fontkit.create(fs.readFileSync(path.join(FONT_DIR, file)))])
    );
  }
  return loadedFonts;
};

// ── Script runs ───────────────────────────────────────────
// Gujarati and Devanagari letters pick their own font. Spaces, digits, punctuation, joiners,
// combining marks and the danda (used by both scripts) are "neutral": they stay in the run around
// them, so a Gujarati word with a full stop or a space inside is shaped as one piece. The Indic
// Noto fonts include those neutral characters too.
const scriptOf = (ch) => {
  const cp = ch.codePointAt(0);
  if (cp >= 0x0a80 && cp <= 0x0aff) return 'gujarati';
  if (cp === 0x0964 || cp === 0x0965) return null;
  if ((cp >= 0x0900 && cp <= 0x097f) || (cp >= 0xa8e0 && cp <= 0xa8ff) || (cp >= 0x1cd0 && cp <= 0x1cff)) return 'devanagari';
  if (/[\s\p{N}\p{P}\p{S}\p{M}‌‍]/u.test(ch)) return null;
  return 'latin';
};

/** Split a string into [{ script, text }] runs, e.g. "Aarav (આરવ)" → Latin "Aarav (" + Gujarati "આરવ)". */
const scriptRuns = (value) => {
  const runs = [];
  let pending = ''; // neutral characters before the first letter
  for (const ch of String(value)) {
    const script = scriptOf(ch);
    const last = runs[runs.length - 1];
    if (!script) {
      // A neutral character joins the run before it only if that run's font can draw it (the Indic
      // fonts lack some symbols, e.g. "½" or "№"); otherwise it goes to a Latin run, never a box.
      if (!last) pending += ch;
      else if (last.script === 'latin' || loadFonts()[`${last.script}-regular`].hasGlyphForCodePoint(ch.codePointAt(0))) last.text += ch;
      else runs.push({ script: 'latin', text: ch });
    } else if (last && last.script === script) {
      last.text += ch;
    } else {
      runs.push({ script, text: (runs.length ? '' : pending) + ch });
    }
  }
  if (!runs.length && pending) runs.push({ script: 'latin', text: pending });
  return runs;
};

const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });

/**
 * Generate the PDF tax invoice in the Lacquer design: a band in the car category's paint,
 * the eight-paint strip, hairline rules and the total set in the same paint. White page so it prints well.
 * Returns a Buffer (synchronously, as both callers expect).
 */
const buildInvoicePdf = (booking, car) => {
  const info = extractBookingInfo(booking, car);
  const paint = paintFor(info.carType);
  const P = paint.hex;
  const ON = paint.on;

  const doc = new PDFDocument({
    size: 'A4',
    margin: 0,
    info: { Title: `Driveaway tax invoice ${info.invoiceNumber}`, Author: 'Driveaway Luxury Rentals' },
  });
  Object.entries(loadFonts()).forEach(([name, font]) => doc.registerFont(name, font));

  const W = A4.w;
  const H = A4.h;
  const M = 16; // page margin

  // Width in mm of a string at a size, measured run by run in the font each run will use.
  const widthOf = (value, { size, bold = false, spacing = 0 }) =>
    scriptRuns(value).reduce((sum, run) => {
      doc.font(`${run.script}-${bold ? 'bold' : 'regular'}`).fontSize(size);
      return sum + doc.widthOfString(run.text, { characterSpacing: spacing * MM }) / MM;
    }, 0);

  /**
   * Draw a string with its baseline at (x, y) mm, switching fonts between script runs.
   * `spacing` is extra space between letters, in mm.
   */
  const draw = (value, x, y, { size = 9.5, bold = false, color = INK, align = 'left', spacing = 0 } = {}) => {
    const str = String(value);
    let cx = align === 'right' ? x - widthOf(str, { size, bold, spacing }) : x;
    doc.fillColor(color);
    for (const run of scriptRuns(str)) {
      doc.font(`${run.script}-${bold ? 'bold' : 'regular'}`).fontSize(size);
      const opts = { lineBreak: false, baseline: 'alphabetic', characterSpacing: spacing * MM };
      doc.text(run.text, cx * MM, y * MM, opts);
      cx += doc.widthOfString(run.text, opts) / MM;
    }
  };

  /** Shorten a string to fit maxWidth mm, ending in "...". Cuts between whole letters, never inside a conjunct. */
  const fit = (value, maxWidth, style) => {
    const str = String(value);
    if (widthOf(str, style) <= maxWidth) return str;
    const graphemes = Array.from(segmenter.segment(str), (s) => s.segment);
    const cut = (n) => `${graphemes.slice(0, n).join('').trimEnd()}...`;
    // Binary search for the most letters that still fit, so long addresses stay cheap to measure.
    let lo = 0;
    let hi = graphemes.length - 1;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (widthOf(cut(mid), style) <= maxWidth) lo = mid;
      else hi = mid - 1;
    }
    return cut(lo);
  };

  /** Break a string into lines no wider than maxWidth mm, at spaces. */
  const wrap = (value, maxWidth, style) =>
    String(value).split(/\s+/).filter(Boolean).reduce((lines, word) => {
      const last = lines[lines.length - 1];
      if (last !== undefined && widthOf(`${last} ${word}`, style) <= maxWidth) {
        return [...lines.slice(0, -1), `${last} ${word}`];
      }
      return [...lines, word];
    }, []);

  const label = (value, x, y, color = MUTED, align = 'left') =>
    draw(String(value).toUpperCase(), x, y, { size: 7, bold: true, color, align, spacing: 0.6 });
  const text = (value, x, y, { size = 9.5, bold = false, color = INK, align = 'left' } = {}) =>
    draw(value, x, y, { size, bold, color, align });

  const rect = (x, y, w, h, color) => doc.rect(x * MM, y * MM, w * MM, h * MM).fill(color);
  const hairline = (y) => {
    doc.moveTo(M * MM, y * MM).lineTo((W - M) * MM, y * MM).lineWidth(0.25 * MM).strokeColor(LINE).stroke();
  };
  const strip = (y, h) => {
    const w = W / PAINT_ORDER.length;
    PAINT_ORDER.forEach((t, i) => rect(i * w, y, w + 0.2, h, PAINTS[t].hex));
  };

  // ── Paint band ─────────────────────────────────────────
  rect(0, 0, W, 54, P);
  text('DRIVEAWAY', M, 17, { size: 15, bold: true, color: ON });
  label('Tax invoice', W - M, 12, ON, 'right');
  text(`#${info.invoiceNumber}`, W - M, 18, { size: 10, bold: true, color: ON, align: 'right' });

  const carName = info.vehicleName.toUpperCase();
  let carLines = wrap(carName, W - 2 * M, { size: 26, bold: true });
  let carSize = 26;
  if (carLines.length > 1) {
    carSize = 21;
    carLines = wrap(carName, W - 2 * M, { size: 21, bold: true }).slice(0, 2);
  }
  // A single word wider than the band (wrap only breaks at spaces) is shortened rather than spilling off the page.
  carLines = carLines.map((line) => fit(line, W - 2 * M, { size: carSize, bold: true }));
  // Two lines start higher so both fit in the band (line height 1.15, as before).
  const carTop = carLines.length > 1 ? 31 : 39;
  carLines.forEach((line, i) => text(line, M, carTop + i * carSize * 1.15 / MM, { size: carSize, bold: true, color: ON }));
  if (paint.type) label(`Paint ${paint.no}  ·  ${paint.type}  ·  ${paint.name}`, M, 47, ON);
  strip(54, 2.2);

  // ── Issued by / Billed to ──────────────────────────────
  let y = 68;
  const half = W / 2 + 4;
  const colWidth = W - M - half;
  label('Issued by', M, y);
  label('Billed to', half, y);
  text('Driveaway Luxury Rentals Pvt. Ltd.', M, y + 7, { bold: true });
  text(fit(info.customerName, colWidth, { size: 9.5, bold: true }), half, y + 7, { bold: true });
  const issuer = ['Shop No. 12, SG Highway, Bodakdev', 'Ahmedabad 380054, Gujarat', 'GSTIN 24DRWAY1234A1Z5', '+91 79-2630-0000 · info@driveaway.in'];
  const billed = [
    info.customerPhone || null,
    info.customerEmail || null,
    info.licenseNumber ? `Licence ${info.licenseNumber}` : null,
    info.address || 'Ahmedabad, Gujarat',
  ].filter(Boolean).map((l) => fit(l, colWidth, { size: 8.5 }));
  issuer.forEach((l, i) => text(l, M, y + 13 + i * 5, { size: 8.5, color: MUTED }));
  billed.forEach((l, i) => text(l, half, y + 13 + i * 5, { size: 8.5, color: MUTED }));

  // ── The drive ──────────────────────────────────────────
  y = 102;
  hairline(y);
  const cols = [
    ['Pickup hub', info.pickupLocation],
    ['Pickup', formatDate(info.pickupDate)],
    ['Return', formatDate(info.returnDate)],
    ['Duration', dayLabel(info.totalDays)],
    ['Issued', formatDate(info.createdAt)],
  ];
  const cw = (W - 2 * M) / cols.length;
  cols.forEach(([k, v], i) => {
    label(k, M + i * cw, y + 8);
    text(fit(v, cw - 2, { size: 9, bold: true }), M + i * cw, y + 14, { size: 9, bold: true });
  });
  hairline(y + 20);

  // ── Fare table: base - deductions = total; taxable + CGST + SGST = total ──
  const body = fareLines(info).map((line) =>
    line.kind === 'base'
      ? [`${info.vehicleName}, base fare`, `${line.days} x ${rs(line.rate)}`, rs(line.amount)]
      : [line.label, line.kind === 'promo' ? 'Discount' : 'Redeemed', `- ${rs(line.amount)}`]
  );
  body.push(['Taxable value', '', rs(info.taxableAmount)]);
  body.push(['CGST 9%', '', rs(info.cgst)]);
  body.push(['SGST 9%', '', rs(info.sgst)]);

  // Plain table: 3 mm above and below each row's text, a hairline under every row.
  const PAD = 3;
  const colX = [M, M + 100, W - M];
  const row = (cells, rowTop, size, styleOf) => {
    const lineH = size * 1.15 / MM;
    const baseline = rowTop + PAD + lineH * 0.8;
    cells.forEach((cell, i) => {
      if (!cell) return;
      const s = styleOf(i, cell);
      const maxW = i === 0 ? 98 : i === 1 ? 42 : W - M - (M + 144);
      text(fit(cell, maxW, { size, bold: s.bold }), colX[i], baseline, { size, ...s, align: i === 2 ? 'right' : 'left' });
    });
    const bottom = rowTop + PAD * 2 + lineH;
    hairline(bottom);
    return bottom;
  };
  y = row(['DESCRIPTION', 'DETAILS', 'AMOUNT'], y + 25, 7, () => ({ bold: true, color: MUTED }));
  body.forEach((cells) => {
    y = row(cells, y, 9, (i, cell) => ({
      bold: i === 2,
      color: i === 2 && cell.startsWith('- ') ? GREEN : i === 1 ? MUTED : INK,
    }));
  });

  // ── Total in the car's paint ───────────────────────────
  y += 6;
  doc.roundedRect(M * MM, y * MM, (W - 2 * M) * MM, 20 * MM, 3 * MM).fill(P);
  label(`${info.payment.totalLabel} (GST included)`, M + 7, y + 11.5, ON);
  text(rs(info.payment.amount), W - M - 7, y + 13, { size: 17, bold: true, color: ON, align: 'right' });

  y += 27;
  label('Amount in words', M, y);
  text(numberToWordsINR(info.payment.amount), M, y + 6, { size: 9 });

  // ── Payment ────────────────────────────────────────────
  y += 13;
  hairline(y);
  const pw = (W - 2 * M) / 3;
  const pay = [
    ['Payment method', info.paymentMethod],
    ['Reference', info.paymentReference],
    ['Status', info.refunded ? `REFUNDED ${formatDate(booking?.refundedAt).toUpperCase()}` : info.payment.short],
  ];
  pay.forEach(([k, v], i) => {
    label(k, M + i * pw, y + 8);
    const style = { size: 9.5, bold: true, color: i === 2 ? STATUS_COLOR[info.payment.key] || INK : INK };
    text(fit(v, pw - 2, style), M + i * pw, y + 14, style);
  });
  hairline(y + 20);

  // ── Footer: flows under the content; moves to a new page if it would not fit ──
  strip(H - 6, 6);
  if (y + 48 > H) { // the payment block ends at y + 20; the footer needs the last ~28mm
    doc.addPage({ size: 'A4', margin: 0 });
    strip(H - 6, 6);
  }
  text('Thank you for driving with Driveaway. This is a computer-generated tax invoice and needs no signature.', M, H - 20, { size: 8, color: MUTED });
  text('Questions? +91 79-2630-0000 · info@driveaway.in · Place of supply: Ahmedabad, Gujarat (24)', M, H - 15, { size: 8, color: MUTED });

  // PDFKit is a stream, but with fonts given as buffers it writes everything synchronously on
  // end(), so the whole file is already in the stream's buffer and can be read straight away.
  doc.end();
  const pdf = doc.read();
  if (!Buffer.isBuffer(pdf) || !pdf.subarray(-8).toString('latin1').includes('%%EOF')) {
    throw new Error('Invoice PDF was not generated completely');
  }
  return pdf;
};

const invoiceFilename = (booking) => `Driveaway_Invoice_${booking?.invoiceNumber || 'booking'}.pdf`;

module.exports = { buildInvoicePdf, invoiceFilename };

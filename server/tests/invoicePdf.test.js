/**
 * Invoice PDF tests. No database or server needed: buildInvoicePdf only takes plain objects.
 * Gujarati and Hindi names must come out in the Noto Indic fonts (embedded, so they are shaped and
 * readable on any device), and English-only invoices should not carry those fonts at all.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildInvoicePdf, invoiceFilename } = require('../utils/invoicePdf');

const car = { name: 'Senna', company: 'McLaren', type: 'Hypercar', dailyRate: 85000 };
const booking = (details = {}) => ({
  invoiceNumber: 'DA-2026-0042',
  totalDays: 3,
  dailyRateSnapshot: 85000,
  discountCode: 'MONSOON10',
  discountAmount: 25500,
  totalAmount: 229500,
  paymentCompleted: true,
  paymentMethod: 'Razorpay (UPI)',
  paymentId: 'pay_Q1w2E3r4T5y6',
  status: 'Confirmed',
  pickupDate: new Date('2026-12-10T00:00:00Z'),
  returnDate: new Date('2026-12-13T00:00:00Z'),
  customerPhone: '+91 98765 43210',
  customerEmail: 'aarav@example.com',
  ...details,
});

// Font names are stored uncompressed in the PDF's font dictionaries ("ABCDEF+NotoSansGujarati-Bold").
const fontsIn = (pdf) => new Set(Array.from(pdf.toString('latin1').matchAll(/\/BaseFont\s*\/[A-Z]{6}\+([\w-]+)/g), (m) => m[1]));

const assertValidPdf = (pdf) => {
  assert.ok(Buffer.isBuffer(pdf), 'returns a Buffer');
  assert.equal(pdf.subarray(0, 5).toString('latin1'), '%PDF-');
  assert.match(pdf.subarray(-16).toString('latin1'), /%%EOF\s*$/);
};

test('Gujarati name and address embed the Gujarati font', () => {
  const pdf = buildInvoicePdf(booking({ customerName: 'આરવ શાહ', address: '૧૨, સી.જી. રોડ, અમદાવાદ' }), car);
  assertValidPdf(pdf);
  const fonts = fontsIn(pdf);
  assert.ok(fonts.has('NotoSansGujarati-Bold'), `bold name font, got ${[...fonts]}`);
  assert.ok(fonts.has('NotoSansGujarati-Regular'), `regular address font, got ${[...fonts]}`);
  assert.ok(fonts.has('NotoSans-Regular') && fonts.has('NotoSans-Bold'));
});

test('Hindi name and address embed the Devanagari font', () => {
  const pdf = buildInvoicePdf(booking({ customerName: 'आरव शाह', address: 'नवरंगपुरा, अहमदाबाद' }), car);
  assertValidPdf(pdf);
  const fonts = fontsIn(pdf);
  assert.ok(fonts.has('NotoSansDevanagari-Bold'), `bold name font, got ${[...fonts]}`);
  assert.ok(fonts.has('NotoSansDevanagari-Regular'), `regular address font, got ${[...fonts]}`);
  assert.ok(!fonts.has('NotoSansGujarati-Bold'));
});

test('mixed scripts in one line use each script\'s font', () => {
  const pdf = buildInvoicePdf(booking({ customerName: 'Aarav આરવ आरव', address: 'Navrangpura, અમદાવાદ, अहमदाबाद' }), car);
  assertValidPdf(pdf);
  const fonts = fontsIn(pdf);
  for (const name of ['NotoSans-Bold', 'NotoSansGujarati-Bold', 'NotoSansDevanagari-Bold', 'NotoSansGujarati-Regular', 'NotoSansDevanagari-Regular']) {
    assert.ok(fonts.has(name), `${name} missing, got ${[...fonts]}`);
  }
});

test('an English invoice embeds only Noto Sans', () => {
  const pdf = buildInvoicePdf(booking({ customerName: 'Aarav Shah', address: '12, C.G. Road, Ahmedabad' }), car);
  assertValidPdf(pdf);
  assert.deepEqual([...fontsIn(pdf)].sort(), ['NotoSans-Bold', 'NotoSans-Regular']);
});

test('very long Indic text and a bare booking still give a one-page PDF', () => {
  const long = 'નવરંગપુરા, અમદાવાદ, ગુજરાત '.repeat(10);
  const pdf = buildInvoicePdf(booking({ customerName: 'श्री क्षत्रिय '.repeat(8), address: long }), { name: 'Phantom Extended Wheelbase Series II', company: 'Rolls-Royce', type: 'Luxury' });
  assertValidPdf(pdf);
  assert.equal(pdf.toString('latin1').match(/\/Type\s*\/Page\b/g).length, 1);

  assertValidPdf(buildInvoicePdf({}, null));
});

test('symbols the Indic fonts lack and an unbroken long car name still build a one-page PDF', () => {
  // "½" and "№" are not in Noto Sans Gujarati, so they fall back to Noto Sans instead of a blank box.
  const pdf = buildInvoicePdf(booking({ customerName: 'આરવ શાહ', address: 'ફ્લેટ № ૧૨½, સી.જી. રોડ, અમદાવાદ' }), { name: 'X'.repeat(80), company: '', type: 'Luxury' });
  assertValidPdf(pdf);
  assert.ok(fontsIn(pdf).has('NotoSansGujarati-Regular'));
  assert.equal(pdf.toString('latin1').match(/\/Type\s*\/Page\b/g).length, 1);
});

test('invoice file name uses the invoice number', () => {
  assert.equal(invoiceFilename({ invoiceNumber: 'DA-1' }), 'Driveaway_Invoice_DA-1.pdf');
  assert.equal(invoiceFilename(null), 'Driveaway_Invoice_booking.pdf');
});

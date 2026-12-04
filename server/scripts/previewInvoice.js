/**
 * Writes sample invoice PDFs (English, Gujarati and Hindi customer details) so the invoice
 * layout can be checked by eye without a database or a booking.
 *
 *   node scripts/previewInvoice.js [output folder] [file name prefix]
 *
 * The output folder defaults to ./invoice-preview (created if missing).
 */
const fs = require('fs');
const path = require('path');
const { buildInvoicePdf, invoiceFilename } = require('../utils/invoicePdf');

const car = { name: 'Senna', company: 'McLaren', type: 'Hypercar', dailyRate: 85000 };

const base = {
  invoiceNumber: 'DA-2026-0042',
  totalDays: 3,
  dailyRateSnapshot: 85000,
  discountCode: 'MONSOON10',
  discountAmount: 25500,
  loyaltyPointsUsed: 5000,
  loyaltyDiscount: 500,
  totalAmount: 229000,
  paymentCompleted: true,
  paidAmount: 229000,
  paymentMethod: 'Razorpay (UPI)',
  paymentId: 'pay_TEST_Q1w2E3r4T5y6',
  status: 'Confirmed',
  pickupDate: new Date('2026-12-10T00:00:00Z'),
  returnDate: new Date('2026-12-13T00:00:00Z'),
  pickupLocation: 'SG Highway hub',
  createdAt: new Date('2026-12-04T10:00:00Z'),
  customerPhone: '+91 98765 43210',
  customerEmail: 'aarav@example.com',
  licenseNumber: 'GJ01 20190012345',
};

const SAMPLES = {
  english: { customerName: 'Aarav Shah', address: '12, C.G. Road, Ahmedabad' },
  gujarati: { customerName: 'આરવ શાહ', address: '૧૨, સી.જી. રોડ, અમદાવાદ' },
  hindi: { customerName: 'आरव शाह', address: 'नवरंगपुरा, अहमदाबाद' },
};

const outDir = path.resolve(process.argv[2] || 'invoice-preview');
const prefix = process.argv[3] || 'invoice';
fs.mkdirSync(outDir, { recursive: true });

for (const [key, details] of Object.entries(SAMPLES)) {
  const booking = { ...base, ...details };
  const file = path.join(outDir, `${prefix}-${key}.pdf`);
  fs.writeFileSync(file, buildInvoicePdf(booking, car));
  process.stdout.write(`${file} (${invoiceFilename(booking)})\n`);
}

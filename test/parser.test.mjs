import { parseInvoice, parseDate, parseAmounts } from '../public/js/invoice-parser.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

test('dates', () => {
  assert.equal(parseDate('12/03/2026'), '2026-12-03');
  assert.equal(parseDate('25/03/2026'), '2026-03-25');
  assert.equal(parseDate('03.12.2026'), '2026-12-03');
  assert.equal(parseDate('Dec 3, 2026'), '2026-12-03');
  assert.equal(parseDate('3 декабря 2026 г.'), '2026-12-03');
  assert.equal(parseDate('2026-11-05'), '2026-11-05');
});
test('amounts', () => {
  assert.deepEqual(parseAmounts('Total $1,250.00'), [1250]);
  assert.deepEqual(parseAmounts('Итого 12 345,67'), [12345.67]);
  assert.deepEqual(parseAmounts('Qty 2   $499.00   $998.00'), [499, 998]);
});
test('typical US invoice', () => {
  const r = parseInvoice(`United Porte Inc
123 Main St, New York NY 10001
Tel: (212) 555-0100
INVOICE
Invoice #: MCD1549
Invoice Date: 11/14/2026
Due Date: 12/14/2026
Bill To: Ship To:
John Smith John Smith
45 Oak Ave 45 Oak Ave
Phone: 917-555-2233
Description Qty Price Amount
Sarto Interior Door 2 $499.00 $998.00
Subtotal $998.00
Tax $88.57
Total $1,086.57
Amount Paid $1,086.57
Balance Due $0.00`);
  assert.deepEqual(r.fields, { invoice_no: 'MCD1549', purchase_date: '2026-11-14', amount_paid: 1086.57, customer_name: 'John Smith', phone: '(917) 555-2233' });
});
test('missing fields are reported, not guessed', () => {
  const r = parseInvoice(`United Porte
Tel 212 555 0100
Invoice No. 00045
Total: $300.00`);
  assert.equal(r.fields.invoice_no, '00045');
  assert.equal(r.fields.amount_paid, 300);
  assert.ok(r.missing.includes('customer_name'));
  assert.ok(r.missing.includes('phone'));
  assert.ok(r.missing.includes('purchase_date'));
});
test('scanned paper refund form', () => {
  const r = parseInvoice(`Money Refund Request Form
Customer Name: Maria Ivanova
Phone Number: 347 555 9012
Invoice No.: UP-2026-0912
Date of Purchase: 10/02/2026
Amount Paid: $ 2,400.00`);
  assert.deepEqual(r.fields, { invoice_no: 'UP-2026-0912', purchase_date: '2026-10-02', amount_paid: 2400, customer_name: 'Maria Ivanova', phone: '(347) 555-9012' });
});
test('russian 1C-style invoice', () => {
  const r = parseInvoice(`Счет на оплату № 1234 от 3 декабря 2026 г.
Покупатель: Петров Иван
Телефон клиента: +1 (718) 555-4411
Итого: 1 500,00`);
  assert.deepEqual(r.fields, { invoice_no: '1234', purchase_date: '2026-12-03', amount_paid: 1500, customer_name: 'Петров Иван', phone: '(718) 555-4411' });
});
test('OCR merges seller address with INVOICE heading (regression)', () => {
  const r = parseInvoice(`United Porte Inc INVOICE
1255 Industrial Ave, Linden NJ 07036 Invoice # MCD1549
Tel: (908) 555-0147 Invoice Date: 11/14/2026
Due Date: 12/14/2026
Bill To:
Olga Petrenko
88 Bay Ridge Pkwy, Brooklyn NY 11209
Total: $2,218.88
Amount Paid: $2,218.88
Balance Due: $0.00`);
  assert.equal(r.fields.invoice_no, 'MCD1549');
  assert.equal(r.fields.customer_name, 'Olga Petrenko');
  assert.equal(r.fields.amount_paid, 2218.88);
  assert.equal(r.fields.purchase_date, '2026-11-14');
  assert.ok(r.missing.includes('phone'), 'seller phone in header must not be used');
});
test('PDF text layer: seller Tel below the INVOICE heading is not the customer phone (regression)', () => {
  const r = parseInvoice(`United Porte Inc
INVOICE
1255 Industrial Ave, Linden NJ 07036
Invoice #: MCD1549
Tel: (908) 555-0147
Invoice Date: 11/14/2026
Due Date: 12/14/2026
Bill To:
Olga Petrenko
88 Bay Ridge Pkwy, Brooklyn NY 11209
olga.p@example.com
Total: $2,218.88
Amount Paid: $2,218.88
Questions? Call us: Tel (908) 555-0147`);
  assert.equal(r.fields.invoice_no, 'MCD1549');
  assert.equal(r.fields.customer_name, 'Olga Petrenko');
  assert.equal(r.fields.phone, undefined);
  assert.ok(r.missing.includes('phone'));
});

// Money Refund Request (United Porte form "Refund_Request_Form_9"): fields + validation.
// Shared by the Node server (server/forms/refund.js) and the browser-only demo (js/demo-api.js),
// so both apply exactly the same rules.
// Each form module in the ecosystem exports the same shape:
//   type, prefix, title, sanitize(raw) -> data, validate(data) -> [{field, code}], summary(data)

export const type = 'refund';
export const prefix = 'RF';
export const title = 'Money Refund Request';

export const REASONS = ['product_defect', 'incorrect_item', 'service_not_rendered', 'overpayment', 'manager_fault', 'details'];
export const RETURN_STATUS = ['returned', 'planned', 'not_needed'];
export const METHODS = ['original', 'credit_card', 'check', 'zelle', 'ach', 'cash', 'store_credit', 'other'];

const str = (v, max = 500) => (v == null ? '' : String(v).trim().slice(0, max));
const money = v => {
  const n = Number(String(v ?? '').replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
};
const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const isSignature = v => typeof v === 'string' && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(v) && v.length < 400_000;

export function sanitize(raw = {}) {
  const amountPaid = money(raw.amount_paid);
  const refundType = raw.refund_type === 'partial' ? 'partial' : 'full';
  return {
    request_date: str(raw.request_date, 10),
    customer_name: str(raw.customer_name, 200),
    phone: str(raw.phone, 40),
    invoice_no: str(raw.invoice_no, 60),
    purchase_date: str(raw.purchase_date, 10),
    amount_paid: amountPaid,
    refund_type: refundType,
    refund_amount: refundType === 'full' ? amountPaid : money(raw.refund_amount),
    refund_method: METHODS.includes(raw.refund_method) ? raw.refund_method : '',
    refund_method_other: str(raw.refund_method_other, 120),
    reasons: Array.isArray(raw.reasons) ? [...new Set(raw.reasons.filter(r => REASONS.includes(r)))] : [],
    reason_details: str(raw.reason_details, 2000),
    goods_return: RETURN_STATUS.includes(raw.goods_return) ? raw.goods_return : '',
    goods_return_date: str(raw.goods_return_date, 10),
    customer_ack: str(raw.customer_ack, 200),
    rep_name: str(raw.rep_name, 200),
    rep_signature: isSignature(raw.rep_signature) ? raw.rep_signature : '',
    rep_signature_date: str(raw.rep_signature_date, 10),
    source: raw.source === 'ocr' ? 'ocr' : 'manual',
    ocr_fields: Array.isArray(raw.ocr_fields) ? raw.ocr_fields.map(f => str(f, 40)).slice(0, 20) : [],
    ocr_text: str(raw.ocr_text, 20000),
  };
}

export function validate(d) {
  const errs = [];
  const need = (field, ok, code = 'required') => { if (!ok) errs.push({ field, code }); };
  need('request_date', isDate(d.request_date), 'date');
  need('customer_name', !!d.customer_name);
  need('phone', d.phone.replace(/\D/g, '').length >= 7, 'phone');
  need('invoice_no', !!d.invoice_no);
  need('purchase_date', isDate(d.purchase_date), 'date');
  need('amount_paid', d.amount_paid != null && d.amount_paid > 0, 'amount');
  need('refund_amount', d.refund_amount != null && d.refund_amount > 0, 'amount');
  if (d.refund_amount != null && d.amount_paid != null && d.refund_amount > d.amount_paid) {
    errs.push({ field: 'refund_amount', code: 'exceeds_paid' });
  }
  need('refund_method', !!d.refund_method);
  if (d.refund_method === 'other') need('refund_method_other', !!d.refund_method_other);
  need('reasons', d.reasons.length > 0);
  if (d.reasons.includes('details')) need('reason_details', !!d.reason_details);
  need('goods_return', !!d.goods_return);
  if (d.goods_return === 'planned') need('goods_return_date', isDate(d.goods_return_date), 'date');
  need('customer_ack', !!d.customer_ack);
  need('rep_name', !!d.rep_name);
  need('rep_signature', !!d.rep_signature);
  need('rep_signature_date', isDate(d.rep_signature_date), 'date');
  return errs;
}

export function summary(d) {
  return {
    customer_name: d.customer_name,
    invoice_no: d.invoice_no,
    amount_paid: d.amount_paid,
    refund_amount: d.refund_amount,
    refund_type: d.refund_type,
    refund_method: d.refund_method,
  };
}


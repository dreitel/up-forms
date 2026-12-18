// Turns raw invoice text (from a PDF text layer or OCR) into refund-form fields.
// Pure function, no DOM: runs in the browser and in Node tests.
// Fields it cannot find with reasonable confidence are left out, so the UI can
// prompt the person for them instead of guessing.

export const OCR_FIELDS = ['customer_name', 'phone', 'invoice_no', 'purchase_date', 'amount_paid'];

// Names of the seller (us) that must never be taken for the customer.
// Add UP store phone numbers to IGNORE_PHONES so they are never used as the customer's phone.
const IGNORE_NAMES = /united\s*porte|unitedporte|sartodoors|юнайтед/i;
const IGNORE_PHONES = new Set([/* e.g. '2125551234' */]);

const MONTHS = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
  январ: 1, феврал: 2, март: 3, апрел: 4, мая: 5, май: 5, июн: 6, июл: 7, август: 8, сентябр: 9, октябр: 10, ноябр: 11, декабр: 12,
};
const pad = n => String(n).padStart(2, '0');

function validYMD(y, m, d) {
  if (y < 100) y += 2000;
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

// Returns the first date in a string as YYYY-MM-DD, or null.
export function parseDate(s) {
  if (!s) return null;
  s = String(s);
  let m;
  if ((m = s.match(/\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/))) return validYMD(+m[1], +m[2], +m[3]);
  if ((m = s.match(/\b(\d{1,2})([/.-])(\d{1,2})\2(\d{2,4})\b/))) {
    let a = +m[1], b = +m[3];
    const y = +m[4];
    // "." is day-first (EU / RU); "/" and "-" are month-first (US) unless the first part can't be a month.
    if (m[2] === '.' || a > 12) [a, b] = [b, a];
    return validYMD(y, a, b);
  }
  const monRe = '([A-Za-zА-Яа-яёЁ]{3,9})\\.?';
  if ((m = s.match(new RegExp(monRe + '\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})')))) {
    const mon = monthNum(m[1]); if (mon) return validYMD(+m[3], mon, +m[2]);
  }
  if ((m = s.match(new RegExp('\\b(\\d{1,2})\\s+' + monRe + ',?\\s+(\\d{4})')))) {
    const mon = monthNum(m[2]); if (mon) return validYMD(+m[3], mon, +m[1]);
  }
  return null;
}
function monthNum(word) {
  const w = word.toLowerCase();
  for (const [k, v] of Object.entries(MONTHS)) if (w.startsWith(k)) return v;
  return null;
}

// All money amounts in a string, in order. Handles $1,234.56 and 1 234,56.
export function parseAmounts(s) {
  const out = [];
  const re = /(\$\s*)?(?<![\d.,])(\d{1,3}(?:[,\s]\d{3})+|\d+)(?:([.,])(\d{2}))?(?![\d])/g;
  let m;
  while ((m = re.exec(s))) {
    const hasCents = m[4] != null;
    const hasDollar = !!m[1];
    // Skip bare integers without $ or cents (quantities, years, zip codes).
    if (!hasCents && !hasDollar) continue;
    const whole = m[2].replace(/[,\s]/g, '');
    const v = Number(whole + (hasCents ? '.' + m[4] : ''));
    if (Number.isFinite(v)) out.push(v);
  }
  return out;
}

export function formatPhone(digits) {
  const d = digits.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : digits.trim();
}
function phonesIn(s) {
  const out = [];
  const re = /(?:\+?1[\s.-]?)?\(?\b(\d{3})\)?[\s.-]?(\d{3})[\s.-]?(\d{4})\b/g;
  let m;
  while ((m = re.exec(s))) {
    const d = m[1] + m[2] + m[3];
    if (!IGNORE_PHONES.has(d)) out.push(formatPhone(d));
  }
  return out;
}

const BLOCK_LABEL = /^(bill(?:ed)?\s*to|sold\s*to|customer(?:\s*(?:info|information|details))?|client|ship\s*to|buyer|purchaser|покупатель|клиент|плательщик|заказчик)(?![\p{L}])\s*[:.\-]?\s*/iu;
const STOP_LABEL = /^(ship\s*to|ship\s*via|invoice|date|terms|description|item|qty|quantity|payment|order|sales\s*rep|p\.?o\.?)/i;

function looksLikeName(s) {
  if (!s) return false;
  s = s.trim();
  if (s.length < 3 || s.length > 80) return false;
  if (IGNORE_NAMES.test(s)) return false;
  if (/@|www\.|https?:/i.test(s)) return false;
  if (/^(address|phone|tel|email|e-mail|date|invoice|ship|bill|customer|name|attn)\b/i.test(s)) return false;
  const letters = (s.match(/[A-Za-zА-Яа-яЁё]/g) || []).length;
  const digits = (s.match(/\d/g) || []).length;
  return letters >= 3 && digits <= 1;
}
function cleanName(s) {
  s = s.replace(/\s{2,}.*$/, '').replace(/[|_]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/[,;:.]+$/, '');
  // OCR often merges two columns ("Bill To"/"Ship To") into one line: "John Smith John Smith".
  const w = s.split(' ');
  if (w.length >= 2 && w.length % 2 === 0) {
    const h = w.length / 2;
    if (w.slice(0, h).join(' ').toLowerCase() === w.slice(h).join(' ').toLowerCase()) s = w.slice(0, h).join(' ');
  }
  return s;
}

export function parseInvoice(text) {
  const raw = String(text || '').replace(/\r/g, '');
  const lines = raw.split('\n').map(l => l.replace(/[|]/g, ' ').replace(/[ \t]+/g, ' ').trim()).filter(Boolean);
  const fields = {};

  // Value after a label on the same line, or on the following line.
  const afterLabel = (labelRe, pick, { sameLine = false } = {}) => {
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(labelRe);
      if (!m) continue;
      const rest = lines[i].slice(m.index + m[0].length).replace(/^[\s:#№.\-–]+/, '');
      const v = pick(rest, lines[i]) ?? (!sameLine && lines[i + 1] ? pick(lines[i + 1], lines[i + 1]) : null);
      if (v != null && v !== '') return v;
    }
    return null;
  };

  // ---- invoice number ----
  const pickInvNo = s => {
    const m = s.match(/^\s*(?:no\.?|number|num|#|№)?\s*[:#№]?\s*([A-ZА-Я]{0,6}[-\s]?\d[A-Za-z0-9\-/]{1,24})/i);
    if (!m) return null;
    const v = m[1].replace(/\s+/g, '');
    if (/^\d{1,2}[/.]\d{1,2}[/.]\d{2,4}$/.test(v)) return null; // that's a date
    return v;
  };
  // Labels with an explicit number marker first ("Invoice #", "Invoice No."), a bare
  // "INVOICE" heading last and same-line only, so we never grab the next line's address.
  const MARK = '(?:no(?![a-z])\\.?|number|num|#|№|id(?![a-z]))';
  fields.invoice_no =
    afterLabel(new RegExp(`\\b(?:invoice|inv)\\.?\\s*${MARK}\\s*[:#№]?`, 'i'), pickInvNo) ??
    afterLabel(/(?:сч[её]т(?:\s+на\s+оплату)?|инвойс)\s*(?:№|#|no\.?)?/i, pickInvNo) ??
    afterLabel(new RegExp(`\\b(?:sales\\s*)?order\\s*${MARK}\\s*[:#№]?`, 'i'), pickInvNo) ??
    afterLabel(new RegExp(`\\breceipt\\s*${MARK}\\s*[:#№]?`, 'i'), pickInvNo) ??
    afterLabel(/\b(?:invoice|order)\b\s*[:]?/i, pickInvNo, { sameLine: true });

  // ---- purchase date ----
  const pickDate = s => parseDate(s);
  fields.purchase_date =
    afterLabel(/(date\s+of\s+purchase|purchase\s+date|invoice\s+date|order\s+date|sale\s+date|date\s+of\s+sale|payment\s+date|date\s+paid|дата\s+покупки|дата\s+сч[её]та)/i, pickDate) ??
    afterLabel(/(?<!due\s)(?<!ship\s)\bdate\b\s*[:]?/i, (s, line) => (/due|ship|expir|valid/i.test(line) ? null : pickDate(s))) ??
    afterLabel(/(?<![\p{L}])от(?![\p{L}])/iu, pickDate) ??
    (() => { for (const l of lines) { if (/due|expir|valid\s+until|ship/i.test(l)) continue; const d = parseDate(l); if (d) return d; } return null; })();

  // ---- amount paid ----
  const lastAmount = s => { const a = parseAmounts(s).filter(v => v > 0); return a.length ? a[a.length - 1] : null; };
  const lineAmount = re => {
    let found = null;
    for (let i = 0; i < lines.length; i++) {
      if (!re.test(lines[i])) continue;
      if (/sub\s*-?\s*total|balance|due|tax(?!\s*incl)|discount|shipping|delivery|qty|quantity/i.test(lines[i]) && !/paid/i.test(lines[i])) continue;
      const v = lastAmount(lines[i]) ?? (lines[i + 1] && !/[a-z]{4,}/i.test(lines[i + 1]) ? lastAmount(lines[i + 1]) : null);
      if (v != null) found = v; // keep the last match (totals are at the bottom)
    }
    return found;
  };
  fields.amount_paid =
    lineAmount(/amount\s+paid|total\s+paid|paid\s+amount|payment\s+received|payments?\s*(?:\/\s*credits?)?\s*[:$\-]|deposit\s+paid|оплачено|сумма\s+оплаты/i) ??
    lineAmount(/grand\s+total|invoice\s+total|total\s+amount|amount\s+total|итого|всего\s+к\s+оплате/i) ??
    lineAmount(/\btotal\b|(?<![\p{L}])всего(?![\p{L}])/iu);

  // ---- customer name & phone ----
  const labeledName = afterLabel(/(customer\s*name|client\s*name|buyer\s*name|имя\s+клиента|фио)\s*[:]?/i, s => (looksLikeName(cleanName(s)) ? cleanName(s) : null));
  let blockName = null, blockPhone = null;
  for (let i = 0; i < lines.length && !(blockName && blockPhone); i++) {
    const m = lines[i].match(BLOCK_LABEL);
    if (!m) continue;
    const block = [lines[i].slice(m[0].length)];
    for (let j = i + 1; j < Math.min(lines.length, i + 7); j++) {
      if (STOP_LABEL.test(lines[j]) || BLOCK_LABEL.test(lines[j])) break;
      block.push(lines[j]);
    }
    for (const b of block) {
      const cand = cleanName(b.replace(/^(name|attn)\s*[:.]?\s*/i, ''));
      if (!blockName && looksLikeName(cand) && !phonesIn(b).length) blockName = cand;
      if (!blockPhone) blockPhone = phonesIn(b)[0] || null;
    }
  }
  fields.customer_name = labeledName ?? blockName;

  // The seller's letterhead is everything above the first customer block ("Bill To", "Customer"…),
  // plus any line naming United Porte. Phones found there are ours, never the customer's.
  const firstBlock = lines.findIndex(l => BLOCK_LABEL.test(l));
  const sellerPhones = new Set();
  lines.forEach((l, i) => { if (i < firstBlock || IGNORE_NAMES.test(l)) phonesIn(l).forEach(p => sellerPhones.add(p)); });
  const notSeller = p => (p && !sellerPhones.has(p) ? p : null);

  const labeledPhone = afterLabel(/(customer\s*phone|client\s*phone|phone\s*number|телефон\s+клиента)\s*[:]?/i, s => notSeller(phonesIn(s)[0]));
  let loosePhone = null;
  if (!labeledPhone && !blockPhone && firstBlock >= 0) {
    // Unlabeled phones below the customer block, only when there is exactly one candidate.
    const cands = new Set();
    lines.forEach((l, i) => { if (i > firstBlock && /(phone|tel|cell|mobile|ph\b|телефон|тел)/i.test(l)) phonesIn(l).filter(notSeller).forEach(p => cands.add(p)); });
    if (cands.size === 1) loosePhone = [...cands][0];
  }
  fields.phone = labeledPhone ?? notSeller(blockPhone) ?? loosePhone;

  const found = OCR_FIELDS.filter(f => fields[f] != null && fields[f] !== '');
  for (const f of OCR_FIELDS) if (!found.includes(f)) delete fields[f];
  return { fields, found, missing: OCR_FIELDS.filter(f => !found.includes(f)) };
}

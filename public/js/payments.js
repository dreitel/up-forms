// Showroom payments: reading the receipt photo, shrinking it, and the Telegram hand-off.
import { t, money, fmtDate, toast, copyText } from './core.js';

/** Pull amount, approval code and invoice number (if printed) out of receipt text. */
export function readReceiptText(text) {
  const lines = String(text || '').split('\n').map(s => s.trim()).filter(Boolean);
  const amountIn = line => {
    const m = line.match(/\$?\s*(\d{1,3}(?:,\d{3})+|\d+)\s*[.,]\s*(\d{2})(?!\d)/g);
    return m ? Number(m.at(-1).replace(/[$\s]/g, '').replace(/,(?=\d{3})/g, '').replace(',', '.')) : null;
  };
  let amount = null;
  for (const re of [/grand total|total amount|amount paid/i, /(?<!sub\s?-?)total/i, /amount|sale/i]) {
    for (const l of lines) if (re.test(l) && !/sub\s*-?\s*total/i.test(l) && amountIn(l) != null) amount = amountIn(l);
    if (amount != null) break;
  }
  const all = lines.join('\n');
  const ref = all.match(/(?:auth(?:orization)?|approval|appr|ref(?:erence)?)\s*(?:code|no\.?|number|#)?\s*[:#]?\s*((?=[A-Z0-9-]*\d)[A-Z0-9-]{4,20})/i)?.[1] || '';
  const invoice = all.match(/invoice\s*(?:no\.?|number|#)?\s*[:#]?\s*((?=[A-Z0-9-]*\d)[A-Z0-9-]{3,20})/i)?.[1] || '';
  return { amount, ref, invoice };
}

/** A phone photo is several MB; 1600px is plenty to read a receipt. */
export async function shrink(file) {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  const blob = await new Promise((res, rej) => c.toBlob(b => (b ? res(b) : rej(new Error('image'))), 'image/jpeg', 0.85));
  return new File([blob], 'receipt.jpg', { type: 'image/jpeg' });
}

export function messageFor(p) {
  return [
    'Showroom payment',
    `Invoice: ${p.invoice_no}`,
    `Method: ${p.method === 'cash' ? 'Cash' : 'Card / terminal'}`,
    `Amount: ${money(p.amount)}`,
    ...(p.method === 'cash' ? [`Change given: ${money(p.change_given)}`] : []),
    ...(p.ref ? [`Approval code: ${p.ref}`] : []),
    `Date: ${fmtDate(p.created_at, true)}`,
    `From: ${p.user_name}`,
    ...(p.note ? [`Note: ${p.note}`] : []),
  ].join('\n');
}

/**
 * Open Telegram with the message. Phones can hand over the photo too; elsewhere
 * Telegram gets the text and the photo is attached by hand. Nothing is sent until
 * the person presses send in Telegram. Returns false if they backed out.
 */
export async function sendToTelegram(p) {
  const text = messageFor(p);
  if (p.photo_url && navigator.canShare) {
    try {
      const file = new File([await (await fetch(p.photo_url)).blob()], `invoice-${p.invoice_no.replace(/[^\w-]/g, '')}.jpg`, { type: 'image/jpeg' });
      if (navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], text }); return true; }
    } catch (e) {
      if (e.name === 'AbortError') return false;
    }
  }
  window.open(`https://t.me/share/url?url=${encodeURIComponent(' ')}&text=${encodeURIComponent(text)}`, '_blank', 'noopener');
  if (p.photo_url) { await copyText(text); toast(t('pay_attach_hint'), 7000); }
  return true;
}

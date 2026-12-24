// Read-only renderings of a refund submission: paper form, attachments, history.
import { t, esc, money, fmtDate } from './core.js';

export const REASONS = ['product_defect', 'incorrect_item', 'service_not_rendered', 'overpayment', 'manager_fault'];
export const METHODS = ['original', 'credit_card', 'check', 'zelle', 'ach', 'cash', 'store_credit', 'other'];
export const methodLabel = d => (d.refund_method === 'other' ? `${t('m_other')}: ${d.refund_method_other}` : d.refund_method ? t('m_' + d.refund_method) : '');

const val = v => (v == null || v === '' ? '&nbsp;' : esc(v));

export function paperHTML(sub, { stamps = true } = {}) {
  const d = sub.data || {};
  const line = (label, v) => `<div class="line"><span class="l">${esc(t(label))}:</span><span class="v">${v}</span></div>`;
  const box = (on, label, extra = '') => `<div class="box ${on ? 'on' : ''}">${esc(label)}${extra}</div>`;
  const a = sub.approval, acc = sub.accounting;
  let stampsHtml = '';
  if (stamps && a && a.action === 'approve') {
    stampsHtml += `<div class="stamp"><h4>✓ ${esc(t('d_approval'))}</h4><div class="grid">
      <div>${esc(t('approved_amount'))}: <b>${money(a.approved_amount)}</b></div>
      <div>${esc(t('approver_name'))}: <b>${esc(a.approver_name)}</b></div>
      <div>${esc(t('f_date'))}: <b>${fmtDate(a.at, true)}</b></div>
      ${a.signature ? `<div><img src="${a.signature}" alt="signature"></div>` : ''}
      ${a.note ? `<div style="grid-column:1/-1">${esc(t('decision_note'))}: ${esc(a.note)}</div>` : ''}</div></div>`;
  } else if (stamps && a && a.action === 'reject') {
    stampsHtml += `<div class="stamp bad"><h4>✕ ${esc(t('status_rejected'))}</h4>${esc(a.by)} · ${fmtDate(a.at, true)}<br>${esc(a.note)}</div>`;
  }
  if (stamps && acc) {
    stampsHtml += `<div class="stamp acc"><h4>✓ ${esc(t('d_accounting'))}</h4><div class="grid">
      <div>${esc(t('f_doc_no_1c'))}: <b>${esc(acc.doc_no_1c)}</b></div>
      <div>${esc(t('f_payment_ref'))}: <b>${esc(acc.payment_ref || t('none'))}</b></div>
      <div>${esc(t('f_refund_date'))}: <b>${fmtDate(acc.refund_date)}</b></div>
      <div>${esc(t('f_amount_refunded'))}: <b>${money(acc.amount_refunded)}</b></div>
      <div>${esc(t('f_method_used'))}: <b>${esc(acc.method_used)}</b></div>
      <div>${esc(acc.by)} · ${fmtDate(acc.at, true)}</div>
      ${acc.note ? `<div style="grid-column:1/-1">${esc(t('f_acc_note'))}: ${esc(acc.note)}</div>` : ''}</div></div>`;
  }

  return `<div class="paper">
    ${sub.ref ? `<div class="refno">${esc(sub.ref)}</div>` : ''}
    <div class="lh-logo"><img src="img/logo-mark.svg" alt=""><span><b>United</b> Porte</span></div>
    <span class="lh-side l"></span><span class="lh-side r"></span>
    <div class="tagline">${esc(t('tagline')).replace(/\|/g, '<i>|</i>')}</div>
    <h1>${esc(t('form_title'))}</h1>

    <div class="bar">${esc(t('sec_a'))}</div>
    ${line('f_request_date', val(d.request_date && fmtDate(d.request_date)))}
    ${d.customer_name ? line('f_customer_name', val(d.customer_name)) : ''}
    ${line('f_phone', val(d.phone))}
    ${line('f_invoice_no', val(d.invoice_no))}
    ${line('f_purchase_date', val(d.purchase_date && fmtDate(d.purchase_date)))}
    ${line('f_amount_paid', val(d.amount_paid != null && money(d.amount_paid)))}
    ${line('f_refund_amount', val(d.refund_amount != null && `${money(d.refund_amount)} (${t('refund_type_' + (d.refund_type || 'full'))})`))}
    ${line('f_refund_method', val(methodLabel(d)))}

    <div class="bar">${esc(t('sec_b'))}</div>
    ${REASONS.map(r => box((d.reasons || []).includes(r), t('r_' + r))).join('')}
    <div style="height:8px"></div>
    ${box((d.reasons || []).includes('details'), t('r_details') + ': ', `<span class="v">${val(d.reason_details)}</span>`)}

    <div class="bar">${esc(t('sec_c'))}</div>
    ${box(d.goods_return === 'returned', t('g_returned'))}
    ${box(d.goods_return === 'planned', t('g_planned') + ' ', `<span class="v">${d.goods_return === 'planned' ? val(fmtDate(d.goods_return_date)) : '&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;'}</span> ${esc(t('g_planned_suffix'))}`)}
    ${box(d.goods_return === 'not_needed', t('g_not_needed'))}

    <div class="bar">${esc(t('sec_d'))}</div>
    ${d.customer_ack ? line('f_customer_ack', val(d.customer_ack)) : ''}
    ${line('f_rep_name', val(d.rep_name))}
    ${d.rep_signature ? `<div class="sig-line"><b>${esc(t('f_signature'))}:</b><span class="sig"><img src="${d.rep_signature}" alt="signature"></span>
      <span class="spacer" style="flex:1"></span><span>${esc(t('f_date'))}: <span class="v" style="border-bottom:1px solid #222;padding:0 8px;font-family:Helvetica,Arial,sans-serif;color:#0b2a6b">${val(d.rep_signature_date && fmtDate(d.rep_signature_date))}</span></span></div>` : ''}

    <div class="note"><b>${esc(t('note_title'))}</b><ul><li>${esc(t('note_1'))}</li><li>${esc(t('note_2'))}</li></ul></div>
    ${stampsHtml}
  </div>`;
}

export function attachmentsHTML(sub) {
  if (!sub.attachments?.length) return `<p class="muted small">${esc(t('d_no_attachments'))}</p>`;
  return `<div class="attach">${sub.attachments.map(a => {
    const url = a.url;
    const isImg = a.mime.startsWith('image/');
    return `<a href="${url}" target="_blank" rel="noopener"><span class="thumb" style="${isImg ? `background-image:url('${url}')` : ''}">${isImg ? '' : 'PDF'}</span>
      <span>${a.kind === 'invoice' ? '🧾 ' : ''}${esc(a.filename)}</span></a>`;
  }).join('')}</div>`;
}

export function historyHTML(sub) {
  return `<ul class="timeline">${(sub.events || []).map(e => `<li><b>${esc(t('ev_' + e.action))}</b> · ${esc(e.user_name || '')}
    <span class="muted small">${fmtDate(e.created_at, true)}</span>${e.note ? `<div class="small">“${esc(e.note)}”</div>` : ''}</li>`).join('')}</ul>`;
}

export function listRowsHTML(subs, cols) {
  return subs.map(s => `<tr data-id="${s.id}">${cols.map(c => {
    switch (c) {
      case 'ref': return `<td><b>${esc(s.ref)}</b></td>`;
      case 'date': return `<td class="small">${fmtDate(s.updated_at)}</td>`;
      case 'customer': return `<td>${esc(s.summary.customer_name)}</td>`;
      case 'invoice': return `<td>${esc(s.summary.invoice_no)}</td>`;
      case 'paid': return `<td class="num">${money(s.summary.amount_paid)}</td>`;
      case 'refund': return `<td class="num"><b>${money(s.summary.refund_amount)}</b></td>`;
      case 'approved': return `<td class="num"><b>${money(s.approval?.approved_amount)}</b></td>`;
      case 'by': return `<td class="small">${esc(s.created_by?.name)}</td>`;
      case 'status': return `<td><span class="status status-${esc(s.status)}">${esc(t('status_' + s.status))}</span></td>`;
      default: return '<td></td>';
    }
  }).join('')}</tr>`).join('');
}

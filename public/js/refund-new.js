// New / returned refund request wizard.
import { boot, api, t, esc, money, today, onLang, applyI18n, showFieldErrors, clearFieldErrors, modal, SignaturePad, errorText, fmtDate } from './core.js';
import { paperHTML, REASONS, METHODS } from './refund-view.js';
import { OCR_FIELDS } from './invoice-parser.js';
import { readInvoice } from './ocr.js';

const user = await boot({ active: 'new' });
const form = document.getElementById('wizard');
const $ = s => document.querySelector(s);
const el = name => form.querySelector(`[name="${name}"]`);

const st = {
  step: 0, maxStep: 0, refundType: 'full',
  ocr: null,                 // { found, missing, text, method, preview, values }
  keep: null,                // source info preserved when editing a returned request
  invoiceFile: null, supporting: [],
  editId: null, existing: null, pendingSig: null,
};
const STEP_FIELDS = [
  [],
  ['request_date', 'customer_name', 'phone', 'invoice_no', 'purchase_date', 'amount_paid'],
  ['refund_amount', 'refund_method', 'refund_method_other'],
  ['reasons', 'reason_details', 'goods_return', 'goods_return_date'],
  ['customer_ack', 'rep_name', 'rep_signature', 'rep_signature_date'],
];

const parseMoney = v => {
  const s = String(v ?? '').replace(/[^0-9.]/g, '');
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
};
const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(v || '');

// ---------- static widgets ----------
$('#reasonsBox').innerHTML = REASONS.map(r =>
  `<label class="check"><input type="checkbox" name="reasons" value="${r}"><span data-i18n="r_${r}"></span></label>`).join('');
applyI18n($('#reasonsBox'));

function fillMethodSelect() {
  const sel = $('#method'), v = sel.value;
  sel.innerHTML = `<option value="">${esc(t('choose'))}</option>` + METHODS.map(m => `<option value="${m}">${esc(t('m_' + m))}</option>`).join('');
  sel.value = v;
}
fillMethodSelect();

const pad = new SignaturePad($('#sig'));
$('#sigClear').onclick = () => pad.clear();

// ---------- collect & validate ----------
function collect() {
  const paid = parseMoney(el('amount_paid').value);
  const keep = st.keep || { source: st.ocr ? 'ocr' : 'manual', ocr_fields: st.ocr?.found || [], ocr_text: st.ocr?.text || '' };
  return {
    request_date: el('request_date').value,
    customer_name: el('customer_name').value.trim(),
    phone: el('phone').value.trim(),
    invoice_no: el('invoice_no').value.trim(),
    purchase_date: el('purchase_date').value,
    amount_paid: paid,
    refund_type: st.refundType,
    refund_amount: st.refundType === 'full' ? paid : parseMoney($('#refundAmt').value),
    refund_method: $('#method').value,
    refund_method_other: el('refund_method_other').value.trim(),
    reasons: [...form.querySelectorAll('input[name="reasons"]:checked')].map(i => i.value),
    reason_details: el('reason_details').value.trim(),
    goods_return: form.querySelector('input[name="goods_return"]:checked')?.value || '',
    goods_return_date: el('goods_return_date').value,
    customer_ack: el('customer_ack').value.trim(),
    rep_name: el('rep_name').value.trim(),
    rep_signature: pad.toDataURL() || st.pendingSig || '',
    rep_signature_date: el('rep_signature_date').value,
    ...keep,
  };
}

function validate(d, fields) {
  const e = [];
  const need = (f, ok, code = 'required') => { if (fields.includes(f) && !ok) e.push({ field: f, code }); };
  need('request_date', isDate(d.request_date), 'date');
  need('customer_name', !!d.customer_name);
  need('phone', d.phone.replace(/\D/g, '').length >= 7, 'phone');
  need('invoice_no', !!d.invoice_no);
  need('purchase_date', isDate(d.purchase_date), 'date');
  need('amount_paid', d.amount_paid > 0, 'amount');
  if (fields.includes('refund_amount')) {
    if (!(d.refund_amount > 0)) e.push({ field: 'refund_amount', code: 'amount' });
    else if (d.amount_paid && d.refund_amount > d.amount_paid) e.push({ field: 'refund_amount', code: 'exceeds_paid' });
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
  return e;
}

// ---------- step navigation ----------
function show(step) {
  st.step = step; st.maxStep = Math.max(st.maxStep, step);
  form.querySelectorAll('.step').forEach(s => s.classList.toggle('hidden', Number(s.dataset.step) !== step));
  [...$('#stepper').children].forEach((li, i) => {
    li.classList.toggle('active', i === step);
    li.classList.toggle('done', i < step || (i <= st.maxStep && i !== step));
    li.style.cursor = i <= st.maxStep && i !== step && i > 0 ? 'pointer' : '';
  });
  $('#backBtn').classList.toggle('hidden', step === 0 || (step === 1 && st.editId));
  $('#nextBtn').classList.toggle('hidden', step === 0 || step === 4);
  $('#submitBtn').classList.toggle('hidden', step !== 4);
  $('#navRow').classList.toggle('hidden', step === 0);
  $('#formError').classList.add('hidden');
  clearFieldErrors(form);
  if (step === 0) { $('#chooser').classList.remove('hidden'); $('#reading').classList.add('hidden'); $('#invoiceInput').value = ''; }
  if (step === 1) renderOcrHints();
  if (step === 2) renderAmount();
  if (step === 4) enterAuthStep();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
$('#stepper').onclick = e => {
  const li = e.target.closest('li'); if (!li) return;
  const i = [...$('#stepper').children].indexOf(li);
  if (i > 0 && i <= st.maxStep && i !== st.step) {
    if (i > st.step && !stepOk(st.step)) return;
    show(i);
  }
};
function stepOk(step) {
  const errs = validate(collect(), STEP_FIELDS[step]);
  if (errs.length) { showFieldErrors(form, errs); return false; }
  return true;
}
$('#nextBtn').onclick = () => { if (stepOk(st.step)) show(st.step + 1); };
$('#backBtn').onclick = () => show(st.step === 1 && !st.editId ? 0 : st.step - 1);
$('#manualBtn').onclick = () => { st.ocr = null; show(1); };

// ---------- step 0: invoice upload + OCR ----------
const dz = $('#dropzone');
$('#invoiceInput').onchange = e => e.target.files[0] && handleInvoice(e.target.files[0]);
dz.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('#invoiceInput').click(); } });
['dragenter', 'dragover'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.add('drag'); }));
['dragleave', 'drop'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.remove('drag'); }));
dz.addEventListener('drop', e => { const f = e.dataTransfer.files[0]; if (f) handleInvoice(f); });

let readingPhase = null;
function renderReadingStatus() {
  if (!readingPhase) return;
  const p = readingPhase;
  $('#readingStatus').textContent = p.phase === 'loading' ? t('ocr_loading') : p.phase === 'pdf' ? t('ocr_pdf')
    : p.phase === 'page' || p.phase === 'ocr' ? t('ocr_page', { n: p.page || 1, total: p.total || 1 }) : p.phase === 'done' ? t('ocr_done') : '';
}

async function handleInvoice(file) {
  if (!/^image\/|application\/pdf/.test(file.type) && !/\.(pdf|jpe?g|png|webp|gif|bmp|tiff?)$/i.test(file.name)) {
    return modal({ title: esc(t('src_upload')), body: `<p>${esc(t('ocr_file_type'))}</p>`, actions: [{ label: t('close'), cls: 'btn-primary' }] });
  }
  st.invoiceFile = file;
  $('#chooser').classList.add('hidden');
  $('#reading').classList.remove('hidden');
  $('#readingError').classList.add('hidden');
  $('#readingPreview').removeAttribute('src');
  if (file.type.startsWith('image/')) $('#readingPreview').src = URL.createObjectURL(file);
  let page = 1, total = 1;
  try {
    const res = await readInvoice(file, p => {
      if (p.phase === 'page') { page = p.page; total = p.total; }
      readingPhase = { ...p, page, total };
      renderReadingStatus();
      const pct = p.phase === 'loading' ? (p.progress || 0) * 20 : p.phase === 'ocr' ? 20 + p.progress * 80 : p.phase === 'done' ? 100 : p.phase === 'pdf' ? 10 : null;
      if (pct != null) $('#readingBar').style.width = Math.round(pct) + '%';
    });
    if (res.preview) $('#readingPreview').src = res.preview;
    st.ocr = { ...res.parsed, text: res.text, method: res.method, preview: res.preview };
    applyOcr(res.parsed.fields);
    await new Promise(r => setTimeout(r, 350));
    if (st.ocr.missing.length) await askMissing(st.ocr.missing);
    show(1);
  } catch (err) {
    console.error(err);
    $('#readingError').innerHTML = `${esc(t('ocr_failed'))}<div class="row" style="margin-top:10px"><button type="button" class="btn btn-sm btn-primary" id="goManual">${esc(t('src_manual'))}</button></div>`;
    $('#readingError').classList.remove('hidden');
    $('#goManual').onclick = () => { st.ocr = { found: [], missing: OCR_FIELDS.slice(), text: '', fields: {} }; show(1); };
  }
}

function applyOcr(fields) {
  st.ocr.values = {};
  for (const f of OCR_FIELDS) {
    if (fields[f] == null) continue;
    const v = f === 'amount_paid' ? Number(fields[f]).toFixed(2) : String(fields[f]);
    el(f).value = v; st.ocr.values[f] = v;
  }
}

// Pop-up asking only for what the invoice did not give us.
async function askMissing(missing) {
  const body = document.createElement('div');
  body.innerHTML = `<p style="margin:0">${esc(t('missing_body'))}</p>` + missing.map(f => {
    const type = f.endsWith('_date') ? 'date' : f === 'phone' ? 'tel' : 'text';
    const input = `<input class="input" data-m="${f}" type="${type}" ${f === 'amount_paid' ? 'inputmode="decimal"' : ''}>`;
    return `<div class="field" data-field="${f}"><label>${esc(t('f_' + f))}</label>${f === 'amount_paid' ? `<div class="input-money">${input}</div>` : input}</div>`;
  }).join('');
  await modal({
    title: '🔎 ' + esc(t('missing_title')), body,
    actions: [
      { label: t('missing_skip'), cls: 'btn-ghost' },
      { label: t('continue'), cls: 'btn-primary', onClick: b => { b.querySelectorAll('[data-m]').forEach(i => { if (i.value.trim()) el(i.dataset.m).value = i.value.trim(); }); } },
    ],
  });
}

// ---------- step 1: OCR hints ----------
function renderOcrHints() {
  const o = st.ocr;
  $('#ocrDetails').classList.toggle('hidden', !o || !o.text);
  if (o && o.text) { $('#ocrText').textContent = o.text; if (o.preview) $('#ocrPreview').src = o.preview; else $('#ocrPreview').classList.add('hidden'); }
  $('#ocrBanner').classList.toggle('hidden', !o);
  if (o) $('#ocrBanner').innerHTML = `🧾 ${esc(t('ocr_found', { n: o.found.length, total: OCR_FIELDS.length }))}`;
  const stillMissing = [];
  for (const f of OCR_FIELDS) {
    const host = form.querySelector(`[data-field="${f}"]`);
    const slot = host.querySelector('.tag-slot');
    const v = el(f).value.trim();
    let tag = '';
    host.classList.remove('missing');
    if (o && !v && o.missing.includes(f)) { tag = `<span class="tag tag-missing">⚠ ${esc(t('tag_missing'))}</span>`; host.classList.add('missing'); stillMissing.push(t('f_' + f)); }
    else if (o && o.values && o.values[f] === v && v) tag = `<span class="tag tag-ocr">✓ ${esc(t('tag_from_invoice'))}</span>`;
    slot.innerHTML = tag;
  }
  $('#missingBanner').classList.toggle('hidden', !stillMissing.length);
  if (stillMissing.length) $('#missingBanner').innerHTML = `⚠ ${esc(t('missing_banner', { list: stillMissing.join(', ') }))}`;
}
OCR_FIELDS.forEach(f => el(f).addEventListener('input', () => st.ocr && renderOcrHints()));
el('amount_paid').addEventListener('blur', e => { const n = parseMoney(e.target.value); if (n != null) e.target.value = n.toFixed(2); });

// ---------- step 2: amount ----------
function renderAmount() {
  const paid = parseMoney(el('amount_paid').value);
  $('#paidLine').textContent = paid ? t('amount_paid_was', { amount: money(paid) }) : t('amount_need_paid');
  $('#fullAmt').textContent = paid ? money(paid) : '';
  form.querySelectorAll('.amount-opt').forEach(b => b.classList.toggle('on', b.dataset.type === st.refundType));
  $('#partialBox').classList.toggle('hidden', st.refundType !== 'partial');
  const amt = parseMoney($('#refundAmt').value);
  $('#partialAmt').textContent = amt ? money(amt) : '$ …';
  $('#pctLine').textContent = paid && amt ? `${t('amount_pct', { pct: Math.round(amt / paid * 1000) / 10 })} · ${t('amount_kept', { amount: money(Math.max(0, paid - amt)) })}` : '';
  $('#methodOtherBox').classList.toggle('hidden', $('#method').value !== 'other');
}
form.querySelectorAll('.amount-opt').forEach(b => b.onclick = () => {
  st.refundType = b.dataset.type; renderAmount();
  if (st.refundType === 'partial') $('#refundAmt').focus();
});
$('#refundAmt').addEventListener('input', renderAmount);
$('#refundAmt').addEventListener('blur', e => { const n = parseMoney(e.target.value); if (n != null) e.target.value = n.toFixed(2); renderAmount(); });
form.querySelectorAll('[data-pct]').forEach(b => b.onclick = () => {
  const paid = parseMoney(el('amount_paid').value); if (!paid) return;
  $('#refundAmt').value = (Math.round(paid * Number(b.dataset.pct)) / 100).toFixed(2); renderAmount();
});
$('#method').onchange = renderAmount;

// ---------- step 3: reasons / return ----------
function syncChecks() {
  form.querySelectorAll('.check').forEach(l => l.classList.toggle('on', !!l.querySelector('input:checked')));
  $('#plannedBox').classList.toggle('hidden', form.querySelector('input[name="goods_return"]:checked')?.value !== 'planned');
}
form.addEventListener('change', e => { if (e.target.matches('input[type=checkbox],input[type=radio]')) syncChecks(); });
el('reason_details').addEventListener('input', e => { const cb = $('#detailsCheck input'); if (e.target.value.trim() && !cb.checked) { cb.checked = true; syncChecks(); } });

// ---------- step 4: authorization ----------
function enterAuthStep() {
  if (!el('rep_name').value) el('rep_name').value = user.name;
  if (!el('rep_signature_date').value) el('rep_signature_date').value = today();
  el('customer_ack').placeholder = el('customer_name').value;
  if (st.pendingSig && pad.empty) requestAnimationFrame(() => { pad.load(st.pendingSig); });
  renderAttachments(); renderReview();
}
pad.onChange = () => { st.pendingSig = null; renderReview(); };
form.addEventListener('input', () => { if (st.step === 4) renderReview(); });

function renderReview() {
  if (st.step !== 4) return;
  $('#review').innerHTML = paperHTML({ ref: st.existing?.ref, data: collect() }, { stamps: false });
}
function renderAttachments() {
  const inv = st.invoiceFile;
  $('#invoiceAttached').innerHTML = inv ? `🧾 ${esc(t('attached_invoice', { name: inv.name }))}` : '';
  $('#supportList').innerHTML = st.supporting.map((f, i) =>
    `<li>${esc(f.name)} <button type="button" class="btn btn-ghost btn-sm" data-rm="${i}" aria-label="remove">✕</button></li>`).join('')
    + (st.existing?.attachments || []).map(a => `<li class="muted">📎 ${esc(a.filename)}</li>`).join('');
}
$('#supportInput').onchange = e => { st.supporting.push(...e.target.files); e.target.value = ''; renderAttachments(); };
$('#supportList').onclick = e => { const b = e.target.closest('[data-rm]'); if (b) { st.supporting.splice(Number(b.dataset.rm), 1); renderAttachments(); } };

// ---------- submit ----------
form.onsubmit = async e => {
  e.preventDefault();
  const d = collect();
  const errs = validate(d, STEP_FIELDS.flat());
  if (errs.length) return goToErrors(errs);
  const fd = new FormData();
  fd.append('form_type', 'refund');
  fd.append('data', JSON.stringify(d));
  if (st.invoiceFile) fd.append('invoice', st.invoiceFile);
  st.supporting.forEach(f => fd.append('supporting', f));
  if (st.editId) fd.append('note', $('#resubmitNote').value.trim());
  const btn = $('#submitBtn');
  btn.disabled = true; btn.textContent = t('submitting');
  try {
    const { submission } = await api(st.editId ? `/api/submissions/${st.editId}` : '/api/submissions', { method: st.editId ? 'PUT' : 'POST', form: fd });
    form.classList.add('hidden'); $('#stepper').classList.add('hidden'); $('#returnedBanner').classList.add('hidden');
    $('#sent').classList.remove('hidden');
    $('#sentBody').textContent = t('sent_body', { ref: submission.ref });
    $('#sentView').href = `forms/refund/view?id=${submission.id}`;
    window.scrollTo({ top: 0 });
  } catch (ex) {
    if (ex.data?.errors) goToErrors(ex.data.errors);
    else { $('#formError').textContent = errorText(ex.data?.error || ex.message); $('#formError').classList.remove('hidden'); }
  } finally { btn.disabled = false; btn.textContent = t('submit_to_admin'); }
};
function goToErrors(errs) {
  const stepOf = f => STEP_FIELDS.findIndex(list => list.includes(f));
  const first = Math.min(...errs.map(x => stepOf(x.field)).filter(i => i >= 0));
  if (first !== st.step) show(first);
  showFieldErrors(form, errs.filter(x => stepOf(x.field) === first));
  $('#formError').textContent = t('err_fix_fields'); $('#formError').classList.remove('hidden');
}

// ---------- language ----------
onLang(() => {
  fillMethodSelect(); renderReadingStatus();
  if (st.step === 1) renderOcrHints();
  if (st.step === 2) renderAmount();
  if (st.step === 4) { renderAttachments(); renderReview(); }
  renderReturned();
  $('#submitBtn').textContent = t('submit_to_admin');
});

// ---------- start: new or returned-for-info ----------
el('request_date').value = today();
const editId = new URLSearchParams(location.search).get('id');
function renderReturned() {
  const a = st.existing?.approval;
  $('#returnedBanner').classList.toggle('hidden', !a);
  if (a) $('#returnedBanner').innerHTML = `↩ ${esc(t('returned_banner', { note: a.note }))} <span class="muted small">— ${esc(a.by)}, ${fmtDate(a.at, true)}</span>`;
}
if (editId) {
  const { submission: s } = await api(`/api/submissions/${encodeURIComponent(editId)}`);
  if (s.status !== 'needs_info' || s.created_by.id !== user.id) { location.replace(`forms/refund/view?id=${s.id}`); }
  st.editId = s.id; st.existing = s;
  const d = s.data;
  st.keep = { source: d.source, ocr_fields: d.ocr_fields || [], ocr_text: d.ocr_text || '' };
  for (const k of ['request_date', 'customer_name', 'phone', 'invoice_no', 'purchase_date', 'refund_method_other', 'reason_details', 'goods_return_date', 'customer_ack', 'rep_name', 'rep_signature_date']) el(k).value = d[k] || '';
  el('amount_paid').value = d.amount_paid != null ? d.amount_paid.toFixed(2) : '';
  st.refundType = d.refund_type || 'full';
  if (st.refundType === 'partial') $('#refundAmt').value = d.refund_amount?.toFixed(2) || '';
  $('#method').value = d.refund_method || '';
  form.querySelectorAll('input[name="reasons"]').forEach(i => { i.checked = (d.reasons || []).includes(i.value); });
  form.querySelectorAll('input[name="goods_return"]').forEach(i => { i.checked = i.value === d.goods_return; });
  st.pendingSig = d.rep_signature || null;
  syncChecks();
  $('#title').dataset.i18n = 'edit_title'; $('#title').textContent = t('edit_title');
  $('#resubmitBox').classList.remove('hidden');
  renderReturned();
  st.maxStep = 4;
  show(1);
} else {
  show(0);
}

// On-device invoice reading. Nothing leaves the browser:
//  • PDFs with a text layer are read directly with pdf.js (fast, exact).
//  • Photos, scans and image-only PDFs go through Tesseract OCR (English + Russian),
//    served from this app's own /vendor folder, so no third-party service is used.
import { parseInvoice } from './invoice-parser.js';

// Absolute URLs from the page's <base>, so this works at / and under a sub-path (GitHub Pages).
const abs = p => new URL(p, document.baseURI).href;
let worker = null;
let progressCb = null;
let pdfjs = null;

function loadScript(src) {
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src; s.onload = res; s.onerror = () => rej(new Error('load ' + src));
    document.head.appendChild(s);
  });
}

async function getWorker() {
  if (worker) return worker;
  if (!window.Tesseract) await loadScript(abs('vendor/tesseract/tesseract.min.js'));
  worker = await window.Tesseract.createWorker(['eng', 'rus'], 1, {
    workerPath: abs('vendor/tesseract/worker.min.js'),
    corePath: abs('vendor/tesseract-core'),
    langPath: abs('vendor/lang'),
    logger: m => progressCb?.(m),
  });
  return worker;
}

async function getPdfjs() {
  if (pdfjs) return pdfjs;
  pdfjs = await import(abs('vendor/pdfjs/pdf.min.mjs'));
  pdfjs.GlobalWorkerOptions.workerSrc = abs('vendor/pdfjs/pdf.worker.min.mjs');
  return pdfjs;
}

// Rebuild reading-order lines from pdf.js text items.
function pdfItemsToText(items) {
  const rows = [];
  for (const it of items) {
    if (!it.str || !it.str.trim()) continue;
    const y = it.transform[5], x = it.transform[4];
    let row = rows.find(r => Math.abs(r.y - y) < 3);
    if (!row) rows.push(row = { y, parts: [] });
    row.parts.push({ x, s: it.str });
  }
  rows.sort((a, b) => b.y - a.y);
  return rows.map(r => r.parts.sort((a, b) => a.x - b.x).map(p => p.s).join(' ')).join('\n');
}

async function renderPdfPage(page, scale) {
  const vp = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  return canvas;
}

// Small phone photos read much better when enlarged before OCR.
async function prepareImage(file) {
  const bmp = await createImageBitmap(file);
  const scale = bmp.width < 1600 ? Math.min(2.5, 2000 / bmp.width) : 1;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale); canvas.height = Math.round(bmp.height * scale);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  return canvas;
}

async function ocrCanvases(canvases, onStep) {
  const w = await getWorker();
  const texts = [];
  for (let i = 0; i < canvases.length; i++) {
    onStep?.({ phase: 'page', page: i + 1, total: canvases.length });
    const { data } = await w.recognize(canvases[i]);
    texts.push(data.text);
  }
  return texts.join('\n');
}

/**
 * Read an invoice file.
 * @param {File} file image or PDF
 * @param {(p:{phase:string, progress?:number, page?:number, total?:number})=>void} onProgress
 * @returns {Promise<{text:string, method:'pdf-text'|'ocr', preview:string, parsed:ReturnType<typeof parseInvoice>}>}
 */
export async function readInvoice(file, onProgress) {
  let pageIndex = 0, pageTotal = 1;
  progressCb = m => {
    if (m.status === 'recognizing text') onProgress?.({ phase: 'ocr', progress: (pageIndex + m.progress) / pageTotal });
    else if (/loading|initializ/i.test(m.status)) onProgress?.({ phase: 'loading', progress: m.progress || 0 });
  };
  const step = s => { if (s.phase === 'page') { pageIndex = s.page - 1; pageTotal = s.total; } onProgress?.(s); };

  let text = '', method = 'ocr', preview = '';
  const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
  if (isPdf) {
    onProgress?.({ phase: 'pdf', progress: 0 });
    const lib = await getPdfjs();
    const doc = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    const pages = Math.min(doc.numPages, 4);
    const parts = [];
    for (let i = 1; i <= pages; i++) {
      const page = await doc.getPage(i);
      parts.push(pdfItemsToText((await page.getTextContent()).items));
      if (i === 1) preview = (await renderPdfPage(page, 1.2)).toDataURL('image/jpeg', 0.85);
    }
    text = parts.join('\n');
    if (text.replace(/\s/g, '').length >= 40) method = 'pdf-text';
    else {
      // Scanned PDF: render pages and OCR them.
      const canvases = [];
      for (let i = 1; i <= pages; i++) canvases.push(await renderPdfPage(await doc.getPage(i), 2.5));
      text = await ocrCanvases(canvases, step);
    }
  } else {
    preview = URL.createObjectURL(file);
    const canvas = await prepareImage(file);
    text = await ocrCanvases([canvas], step);
  }
  onProgress?.({ phase: 'done', progress: 1 });
  return { text, method, preview, parsed: parseInvoice(text) };
}

export async function terminateOcr() { if (worker) { await worker.terminate(); worker = null; } }

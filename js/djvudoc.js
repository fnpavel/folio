// DjVu pages, decoded locally in a dedicated worker. Text is available only
// if the scan has an embedded OCR layer; there is no automatic OCR.
import { viewport } from './document.js';

class Decoder {
  constructor() {
    this.worker = new Worker(new URL('./djvu-worker.js', import.meta.url));
    this.jobs = new Map();
    this.next = 0;
    this.worker.onmessage = ({ data: { id, result, error } }) => {
      const job = this.jobs.get(id);
      if (!job) return;
      this.jobs.delete(id);
      error ? job.reject(new Error(error)) : job.resolve(result);
    };
    this.worker.onerror = e => this.destroy(new Error(e.message || 'DjVu decoder failed.'));
    this.worker.onmessageerror = () => this.destroy(new Error('Could not decode DjVu data.'));
  }
  request(action, args = {}, transfer = []) {
    if (!this.worker) return Promise.reject(new Error('DjVu document is closed.'));
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      this.jobs.set(id, { resolve, reject });
      try { this.worker.postMessage({ id, action, ...args }, transfer); }
      catch (e) { this.jobs.delete(id); reject(e); }
    });
  }
  destroy(reason = new Error('DjVu document is closed.')) {
    this.worker?.terminate();
    this.worker = null;
    for (const job of this.jobs.values()) job.reject(reason);
    this.jobs.clear();
  }
}

// OCR boxes are in original bottom-left coordinates. The image decoder may
// rotate the scan; the corresponding text items must be rotated along with it.
function textItem(zone, info) {
  const { width: W, height: H, rotation } = info;
  let { x, y, width, height, text } = zone;
  if (!text || !width || !height) return null;
  const size = height;
  const baseline = y + height * .2;
  const map = (x, y) => rotation === 90 ? [y, W - x] :
    rotation === 180 ? [W - x, H - y] :
    rotation === 270 ? [H - y, x] : [x, y];
  const [bx, by] = map(x, baseline);
  const [ex, ey] = map(x + size, baseline);
  const [ux, uy] = map(x, baseline + size);
  return {
    str: text.replace(/\s+/g, ' '), width, height: size,
    transform: [ex - bx, ey - by, ux - bx, uy - by, bx, by], fontName: 'ocr',
    hasEOL: /[\r\n]/.test(text),
  };
}

export async function openDjvu(bytes) {
  const client = new Decoder();
  try {
    const data = bytes instanceof Uint8Array ? bytes.slice().buffer : bytes.slice(0);
    const numPages = await client.request('open', { bytes: data }, [data]);
    const pages = new Map();
    return {
      format: 'djvu', numPages, getMetadata: async () => ({ info: {} }),
      getOutline: () => client.request('outline'),
      getPageLabels: async () => null,
      async getPage(n) {
        if (!Number.isInteger(n) || n < 1 || n > numPages) throw new RangeError('Invalid page.');
        if (!pages.has(n)) pages.set(n, client.request('info', { page: n }));
        const info = await pages.get(n);
        const sideways = info.rotation === 90 || info.rotation === 270;
        const w = sideways ? info.height : info.width, h = sideways ? info.width : info.height;
        return {
          getViewport: ({ scale = 1 } = {}) => viewport(w, h, scale),
          render: ({ canvasContext: ctx, viewport: vp }) => ({ promise: (async () => {
            const { width, height, pixels } = await client.request('render', { page: n });
            const image = new ImageData(pixels, width, height);
            if (typeof createImageBitmap === 'function') {
              const bmp = await createImageBitmap(image);
              try { ctx.drawImage(bmp, 0, 0, vp.width, vp.height); } finally { bmp.close(); }
            } else {
              const c = document.createElement('canvas');
              c.width = width; c.height = height;
              c.getContext('2d').putImageData(image, 0, 0);
              ctx.drawImage(c, 0, 0, vp.width, vp.height);
              c.width = c.height = 1;
            }
          })() }),
          async getTextContent() {
            const { zones, text } = await client.request('text', { page: n });
            const items = (zones || []).map(zone => textItem(zone, info)).filter(Boolean);
            // Some OCR files have plain text but no positioned text zones.
            if (!items.length && text.trim()) items.push({
              str: text, width: w, height: 1, transform: [1,0,0,1,0,h], fontName:'ocr', hasEOL:true,
            });
            return { items, styles: { ocr: { fontFamily: 'serif', ascent: .8, descent: -.2 } } };
          },
          cleanup() {},
        };
      },
      destroy() { pages.clear(); client.destroy(); },
    };
  } catch (e) {
    client.destroy();
    throw e;
  }
}

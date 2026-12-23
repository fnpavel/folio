// The GPL DjVu decoder runs in its own worker, with a file/bitmap/text message interface.
// No URLs or remote page dependencies are accepted.
importScripts('../vendor/djvu/djvu.js');

let doc;
let queue = Promise.resolve();
async function handle({ action, bytes, page: n }) {
  if (action === 'open') {
    doc = new DjVu.Document(bytes);
    if (!doc.isBundled()) throw new Error('Multi-file DjVu is not supported. Open a bundled .djvu file.');
    const pages = doc.getPagesQuantity();
    if (!pages) throw new Error('This DjVu has no pages.');
    return pages;
  }
  if (action === 'outline') {
    const walk = (items, depth = 0) => depth > 3 ? [] : (items || []).slice(0, 400).map(it => {
      let page = null;
      try { page = doc.getPageNumberByUrl(it.url); } catch {}
      return { title: it.description, dest: page ? [page - 1] : null, items: walk(it.children, depth + 1) };
    });
    return walk(doc.getContents());
  }
  const p = await doc.getPage(n);
  const width = p.getWidth(), height = p.getHeight(), rotation = p.getRotation();
  if (action === 'info') return { width, height, rotation };
  if (action === 'render') {
    // Let malformed pages fail without allocating unbounded pixel buffers.
    if (width * height > 100e6) throw new Error('DjVu page is too large to render.');
    const im = p.getImageData();
    // A decoder may reuse native pixel data. Transfer a copy rather than detaching its cache.
    return { width: im.width, height: im.height, pixels: im.data.slice() };
  }
  if (action === 'text') return { zones: p.getNormalizedTextZones(), text: p.getText() || '' };
  throw new Error('Unknown DjVu request.');
}
self.onmessage = ({ data }) => {
  queue = queue.then(async () => {
    try {
      const result = await handle(data);
      self.postMessage({ id: data.id, result }, result?.pixels ? [result.pixels.buffer] : []);
    } catch (error) {
      self.postMessage({ id: data.id, error: error?.message || String(error) });
    }
  });
};

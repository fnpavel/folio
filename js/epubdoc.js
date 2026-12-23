// A self-contained EPUB 2/3 renderer for Folio's physical, fixed-size leaves.
// XHTML is parsed as data, never inserted into the document. Only resources from
// the archive can be used. Pagination is independent of window size and zoom.
import { unzip } from './zip.js';
import { viewport } from './document.js';

const W = 600, H = 840, M = 52, BODY = 19, LINE = 1.42;
const IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', avif: 'image/avif' };
const elements = (node, tag) => node ? [...node.getElementsByTagNameNS('*', tag)] : [];
const first = (node, tag) => elements(node, tag)[0];
const nameOf = node => node.localName?.toLowerCase() || '';
const contentOf = node => node?.textContent?.replace(/\s+/g, ' ').trim() || '';
const property = (el, key) => (el.getAttribute(key) || '').split(/\s+/);
const BASE = 'https://local.epub.invalid/';

function resolve(base, href) {
  try {
    const u = new URL(href, BASE + base.split('/').map(encodeURIComponent).join('/'));
    if (u.origin !== new URL(BASE).origin) return null;
    return { path: decodeURIComponent(u.pathname.slice(1)), fragment: decodeURIComponent(u.hash.slice(1)) };
  } catch { return null; }
}
function xml(text, path) {
  const parser = new DOMParser();
  let doc = parser.parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) {
    // EPUB 2 XHTML sometimes relies on HTML named entities from an external
    // DTD, which browsers do not load in XML parsing. Decode only entity
    // tokens, not the book's HTML, then retry as inert XML.
    const decoder = document.createElement('textarea');
    const normalized = text.replace(/&[a-z][a-z0-9]+;/gi, entity => {
      if (/^&(amp|lt|gt|quot|apos);$/.test(entity)) return entity;
      decoder.innerHTML = entity;
      return decoder.value === entity ? entity :
        Array.from(decoder.value, ch => '&#' + ch.codePointAt(0) + ';').join('');
    });
    doc = parser.parseFromString(normalized, 'application/xml');
  }
  if (doc.getElementsByTagName('parsererror').length) throw new Error('Invalid EPUB XML: ' + path);
  return doc;
}
async function readXml(archive, path) {
  const entry = archive.get(path);
  if (!entry) throw new Error('Missing EPUB resource: ' + path);
  const bytes = new Uint8Array(await entry.arrayBuffer());
  const encoding = (bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 60 && bytes[1] === 0) ? 'utf-16le' :
    (bytes[0] === 0xfe && bytes[1] === 0xff) || (bytes[0] === 0 && bytes[1] === 60) ? 'utf-16be' : 'utf-8';
  return xml(new TextDecoder(encoding).decode(bytes), path);
}
function fontOf(s) {
  return `${s.italic ? 'italic ' : ''}${s.bold ? 'bold ' : ''}${s.size || BODY}px ${s.mono ? 'monospace' : "'Folio Serif', Georgia, serif"}`;
}
const blockNames = new Set(['p','div','section','article','aside','header','footer','main','blockquote','li',
  'h1','h2','h3','h4','h5','h6','center','pre','dt','dd','figcaption','figure','table','tr','td','th','ul','ol','dl','body']);
const ignore = new Set(['script','style','head','iframe','object','embed','audio','video','source','math','form','button','input']);
function collect(body, path) {
  const blocks = [];
  let runs = [], anchors = [], style = {};
  function flush() {
    if (runs.some(r => r.text.trim())) {
      blocks.push({ kind: 'text', runs, anchors, style });
      anchors = [];
    }
    runs = [];
  }
  function visit(node, inherited = {}, parentStyle = {}) {
    if (node.nodeType === 3 || node.nodeType === 4) {
      if (node.nodeValue) runs.push({ text: parentStyle.pre ? node.nodeValue : node.nodeValue.replace(/\s+/g, ' '), ...inherited });
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = nameOf(node);
    if (ignore.has(tag) || node.hasAttribute('hidden') || /display\s*:\s*none/i.test(node.getAttribute('style') || '')) return;
    const block = blockNames.has(tag);
    const nextStyle = { ...parentStyle };
    const inline = { ...inherited };
    if (/^h[1-6]$/.test(tag)) {
      nextStyle.size = tag === 'h1' ? 31 : tag === 'h2' ? 26 : 22;
      nextStyle.heading = true; inline.bold = true;
    }
    if (tag === 'blockquote' || tag === 'dd') nextStyle.indent = 22;
    if (tag === 'pre') { nextStyle.pre = true; inline.mono = true; }
    if (tag === 'em' || tag === 'i' || tag === 'cite') inline.italic = true;
    if (tag === 'b' || tag === 'strong' || tag === 'th') inline.bold = true;
    if (tag === 'code' || tag === 'kbd') inline.mono = true;
    const css = node.getAttribute('style') || '';
    if (/font-style\s*:\s*italic/i.test(css)) inline.italic = true;
    if (/font-weight\s*:\s*(bold|[6-9]00)/i.test(css)) inline.bold = true;
    if (node.getAttribute('align') === 'center' || /text-align\s*:\s*center/i.test(css) || tag === 'center') nextStyle.align = 'center';
    if (block) { flush(); style = nextStyle; }
    const id = node.getAttribute('id') || node.getAttribute('name');
    if (id) anchors.push(id);
    if (tag === 'br') runs.push({ text: '\n', ...inline });
    else if (tag === 'hr') { flush(); blocks.push({ kind: 'rule', anchors }); anchors = []; }
    else if (tag === 'img' || (tag === 'image' && node.namespaceURI === 'http://www.w3.org/2000/svg')) {
      flush();
      const src = node.getAttribute('src') || node.getAttribute('href') || node.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
      const resource = src && resolve(path, src);
      if (resource) { blocks.push({ kind: 'image', path: resource.path, alt: node.getAttribute('alt') || '', anchors }); anchors = []; }
      else if (node.getAttribute('alt')) runs.push({ text: node.getAttribute('alt'), ...inline });
    } else {
      if (tag === 'li') runs.push({ text: '• ', ...inline });
      for (const child of node.childNodes) visit(child, inline, nextStyle);
    }
    if (block) { flush(); style = parentStyle; }
  }
  visit(body);
  flush();
  return blocks;
}

function loadImage(blob) {
  const url = URL.createObjectURL(blob);
  const img = new Image();
  return new Promise((resolve, reject) => {
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Unreadable EPUB image.')); };
    img.src = url;
  });
}

async function readNavigation(archive, manifest, packagePath) {
  const nav = [...manifest.values()].find(m => m.properties.includes('nav'));
  if (nav) {
    try {
      const doc = await readXml(archive, nav.path);
      const toc = elements(doc, 'nav').find(n => (n.getAttributeNS('http://www.idpf.org/2007/ops','type') || n.getAttribute('epub:type') || '').split(/\s+/).includes('toc')) || first(doc, 'nav');
      const walk = list => [...(list?.children || [])].filter(li => nameOf(li) === 'li').map(li => {
        const a = [...li.children].find(el => ['a','span'].includes(nameOf(el)));
        const nested = [...li.children].find(el => nameOf(el) === 'ol');
        return { title: contentOf(a), link: a && resolve(nav.path, a.getAttribute('href') || ''), children: walk(nested) };
      });
      const entries = walk(first(toc, 'ol'));
      if (entries.length) return entries;
    } catch { /* EPUB 2 NCX or spine chapters are a useful fallback. */ }
  }
  const ncx = [...manifest.values()].find(m => m.type === 'application/x-dtbncx+xml');
  if (ncx) {
    try {
      const doc = await readXml(archive, ncx.path);
      const walk = el => [...(el?.children || [])].filter(n => nameOf(n) === 'navpoint').map(n => ({
        title: contentOf(first(n, 'navLabel')), link: resolve(ncx.path, first(n, 'content')?.getAttribute('src') || ''),
        children: walk(n),
      }));
      return walk(first(doc, 'navMap'));
    } catch {}
  }
  return [];
}

export async function openEpub(bytes) {
  const sizeLimit = 256 * 1024 * 1024;
  if (bytes.byteLength > sizeLimit) throw new Error('EPUB archive is too large.');
  const archive = await unzip(new Blob([bytes]), { maxBytes: sizeLimit, maxEntries: 25000 });
  const container = await readXml(archive, 'META-INF/container.xml');
  const rootPath = first(container, 'rootfile')?.getAttribute('full-path');
  const packagePath = rootPath && resolve('', rootPath)?.path;
  if (!packagePath) throw new Error('EPUB package is missing.');
  const opf = await readXml(archive, packagePath);
  const metadata = first(opf, 'metadata');
  if (!metadata) throw new Error('EPUB metadata is missing.');
  const title = contentOf(first(metadata, 'title'));
  const author = elements(metadata, 'creator').map(contentOf).filter(Boolean).join(', ');
  const manifest = new Map();
  for (const it of elements(opf, 'item')) {
    const path = resolve(packagePath, it.getAttribute('href') || '')?.path;
    if (path) manifest.set(it.getAttribute('id'), { path, type: it.getAttribute('media-type') || '', properties: property(it, 'properties') });
  }
  const spine = elements(opf, 'itemref').map(it => ({ item: manifest.get(it.getAttribute('idref')), linear: it.getAttribute('linear') !== 'no' }))
    .filter(x => x.item && /xhtml\+xml|text\/html/.test(x.item.type));
  if (!spine.length) throw new Error('EPUB contains no readable XHTML spine.');
  const encryption = archive.get('META-INF/encryption.xml');
  if (encryption) {
    const enc = xml(await encryption.text(), 'META-INF/encryption.xml');
    const encrypted = elements(enc, 'CipherReference').map(el => resolve('', el.getAttribute('URI') || '')?.path);
    if (spine.some(s => encrypted.includes(s.item.path))) throw new Error('DRM-encrypted EPUB content is not supported.');
  }

  // Embedded font files/CSS are not executed; use our packaged book font and
  // a single page geometry to keep marks and page numbers independent of zoom.
  await Promise.all([document.fonts.load("19px 'Folio Serif'"), document.fonts.load("italic 19px 'Folio Serif'")]).catch(() => {});
  const ctx = document.createElement('canvas').getContext('2d');
  const pages = [], links = new Map(), fallback = [], dimensions = new Map();
  let current, y;
  function startPage() { current = { commands: [], items: [] }; pages.push(current); y = M; }
  const pageNo = () => pages.length;
  function room(height) {
    if (!current || (current.commands.length && y + height > H - M)) startPage();
  }
  function bind(path, anchors = []) {
    if (!links.has(path)) links.set(path, pageNo());
    for (const anchor of anchors) links.set(path + '#' + anchor, pageNo());
  }
  const resourceType = new Map([...manifest.values()].map(m => [m.path, m.type]));
  function imageBlob(path) {
    const blob = archive.get(path);
    const type = resourceType.get(path) || IMAGE_TYPES[path.split('.').pop()?.toLowerCase()];
    return blob && type && Object.values(IMAGE_TYPES).includes(type) ? blob.slice(0, blob.size, type) : null;
  }
  async function imageSize(path) {
    if (!dimensions.has(path)) {
      const blob = imageBlob(path);
      if (!blob) return null;
      const size = await loadImage(blob).then(img => [img.naturalWidth, img.naturalHeight], () => null);
      dimensions.set(path, size?.every(v => v > 0) ? size : null);
    }
    return dimensions.get(path);
  }
  async function addImage(block, path, cover = false) {
    const size = await imageSize(block.path);
    if (!size) return false;
    const maxW = cover ? W : W - 2*M, maxH = cover ? H : H - 2*M - 8;
    const scale = Math.min(maxW / size[0], maxH / size[1]);
    const width = size[0] * scale, height = size[1] * scale;
    if (cover) startPage();
    else room(height + 8);
    if (path) bind(path, block.anchors);
    current.commands.push({ kind: 'image', path: block.path, x: (W-width)/2, y: cover ? (H-height)/2 : y, width, height });
    y += height + 8;
    return true;
  }
  function addText(block, path) {
    const s = block.style || {}, size = s.size || BODY, lineHeight = size * LINE, indent = s.indent || 0;
    const max = W - 2*M - indent;
    let line = [], width = 0, anchored = false;
    const space = r => /^ +$/.test(r.text);
    const measure = r => { ctx.font = fontOf(r); return ctx.measureText(r.text).width; };
    function emit(force = false) {
      while (line.length && space(line[line.length - 1])) width -= line.pop().width;
      if (!line.length && !force) return;
      room(lineHeight);
      if (!anchored) { bind(path, block.anchors); anchored = true; }
      let x = M + indent + (s.align === 'center' ? Math.max(0, (max-width)/2) : 0);
      const base = y + size;
      // Coalesce adjacent same-face pieces for accurate text selection/kerning.
      const groups = [];
      for (const r of line) {
        const last = groups[groups.length-1];
        if (last && last.font === fontOf(r)) { last.text += r.text; last.width += r.width; }
        else groups.push({ ...r, font: fontOf(r) });
      }
      for (let i = 0; i < groups.length; i++) {
        const r = groups[i];
        const fontName = r.mono ? 'mono' : 'serif';
        current.commands.push({ kind: 'text', text: r.text, font: r.font, x, y: base });
        current.items.push({ str: r.text, width: r.width, height: size,
          transform: [size,0,0,size,x,H-base], fontName, hasEOL: i === groups.length-1 });
        x += r.width;
      }
      y += lineHeight; line = []; width = 0;
    }
    function put(r) {
      const w = measure(r);
      if (space(r) && (!line.length || space(line[line.length-1]))) return;
      if (width + w > max && line.length) emit();
      if (space(r) && (!line.length || space(line[line.length-1]))) return;
      if (w > max && r.text.length > 1) {
        for (const char of r.text) put({ ...r, text: char });
        return;
      }
      line.push({ ...r, width: w }); width += w;
    }
    if (s.heading && current?.commands.length) room(lineHeight * 2.5);
    for (const r of block.runs) {
      for (const part of r.text.replace(/\r\n?/g, '\n').match(/\n|[^\S\n]+|[^\s]+/gu) || []) {
        if (part === '\n') emit(true);
        else put({ ...r, size, text: /^\s+$/.test(part) ? ' ' : part });
      }
    }
    emit();
    y += size * (s.heading ? .55 : .38);
  }

  const coverRef = elements(metadata, 'meta').find(m => m.getAttribute('name') === 'cover')?.getAttribute('content');
  const cover = [...manifest.values()].find(m => m.properties.includes('cover-image')) || manifest.get(coverRef);
  const hasCover = cover && await addImage({ path: cover.path, anchors: [] }, null, true);

  // The spine is the reading order, not zip name order. A cover XHTML which only
  // repeats the explicit cover image is mapped to that first leaf instead.
  for (const { item } of spine) {
    let chapter;
    try { chapter = await readXml(archive, item.path); }
    catch (error) { throw new Error('Cannot read EPUB chapter ' + item.path + ': ' + error.message); }
    const body = first(chapter, 'body');
    if (!body) continue;
    const blocks = collect(body, item.path);
    if (!blocks.length) continue;
    if (hasCover && blocks.every(b => b.kind === 'image' && b.path === cover.path)) {
      links.set(item.path, 1);
      for (const b of blocks) for (const a of b.anchors || []) links.set(item.path + '#' + a, 1);
      continue;
    }
    // Preserve spine order, including supplementary XHTML content.
    current = null;
    for (const b of blocks) {
      if (b.kind === 'text') addText(b, item.path);
      else if (b.kind === 'image') {
        if (!await addImage(b, item.path) && b.alt) addText({ runs: [{ text: b.alt }], anchors: b.anchors }, item.path);
      } else {
        room(24); bind(item.path, b.anchors);
        current.commands.push({ kind: 'rule', x: W/3, y: y+8, width: W/3 });
        y += 24;
      }
    }
    if (links.has(item.path)) {
      const heading = [...elements(body, 'h1'), ...elements(body, 'h2'), ...elements(body, 'h3')][0];
      const label = contentOf(heading) || contentOf(first(chapter,'title'));
      if (label) fallback.push({ title: label, dest: [links.get(item.path)-1], items: [] });
    }
  }
  if (!pages.length || (hasCover && pages.length === 1)) throw new Error('EPUB has no readable content beyond its cover.');
  const nav = await readNavigation(archive, manifest, packagePath);
  const walk = (entries, depth = 0) => depth > 3 ? [] : entries.slice(0,400).map(e => {
    const p = e.link && (links.get(e.link.path + '#' + e.link.fragment) || links.get(e.link.path));
    return { title: e.title, dest: p ? [p-1] : null, items: walk(e.children, depth + 1) };
  });
  const outline = walk(nav);
  const styles = { serif: {fontFamily:'serif', ascent:.8, descent:-.2}, mono: {fontFamily:'monospace', ascent:.8, descent:-.2} };
  return {
    format: 'epub', numPages: pages.length, getMetadata: async () => ({ info: { Title: title, Author: author } }),
    getOutline: async () => outline.some(e => e.dest || e.items.length) ? outline : fallback,
    getPageLabels: async () => null,
    async getPage(n) {
      const p = pages[n-1];
      if (!p) throw new RangeError('Invalid EPUB page.');
      return {
        getViewport: ({scale = 1} = {}) => viewport(W,H,scale),
        getTextContent: async () => ({ items: p.items, styles }),
        render: ({canvasContext: ctx, viewport: vp}) => ({ promise: (async () => {
          ctx.save();
          try {
            ctx.scale(vp.width/W, vp.height/H);
            ctx.fillStyle = '#fff'; ctx.fillRect(0,0,W,H);
            ctx.fillStyle = '#202020'; ctx.textBaseline = 'alphabetic';
            for (const cmd of p.commands) {
              if (cmd.kind === 'text') { ctx.font = cmd.font; ctx.fillText(cmd.text, cmd.x, cmd.y); }
              else if (cmd.kind === 'rule') { ctx.fillRect(cmd.x,cmd.y,cmd.width,1); }
              else {
                const blob = imageBlob(cmd.path);
                if (blob) {
                  const img = await loadImage(blob);
                  ctx.drawImage(img,cmd.x,cmd.y,cmd.width,cmd.height);
                }
              }
            }
          } finally { ctx.restore(); }
        })() }),
        cleanup() {},
      };
    },
    destroy() { pages.length = 0; archive.clear(); dimensions.clear(); },
  };
}

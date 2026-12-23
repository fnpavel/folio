import { openDocument } from '../js/document.js';
import { formatOf } from '../js/formats.js';
import { readMeta, readOutline, renderPageToCanvas } from '../js/pdfdoc.js';
import { readPage } from '../js/text.js';
import { zip } from '../js/zip.js';

const log = document.querySelector('pre');
const out = s => { log.textContent += s + '\n'; };
const check = (ok, name) => { if (!ok) throw new Error(name); out('PASS — ' + name); };
async function testEpub() {
  const book = await zip(Object.entries({
    'mimetype': 'application/epub+zip',
    'META-INF/container.xml': '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
    'book.opf': '<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Folio Test</dc:title><dc:creator>Example Author</dc:creator></metadata><manifest><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/><item id="two" href="two.xhtml" media-type="application/xhtml+xml"/><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/></manifest><spine><itemref idref="one"/><itemref idref="two"/></spine></package>',
    'one.xhtml': '<html xmlns="http://www.w3.org/1999/xhtml"><body><h1 id="start">Chapter One</h1><p>Hello&nbsp;<em>Folio</em>.</p>' + '<p>These words should wrap and paginate to the following pages. A long book can be read using the same physical leaves.</p>'.repeat(80) + '</body></html>',
    'two.xhtml': '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Chapter Two</title></head><body><h1>Chapter Two</h1><p>End.</p></body></html>',
    'nav.xhtml': '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="one.xhtml#start">Chapter One</a></li><li><a href="two.xhtml">Chapter Two</a></li></ol></nav></body></html>',
  }).map(([name,text]) => ({ name, blob: new Blob([text]) })));
  const bytes = await book.arrayBuffer();
  const doc = await openDocument(bytes, 'epub');
  try {
    const m = await readMeta(doc, 'test.epub');
    const toc = await readOutline(doc);
    const t = await readPage(doc, 1, m.aspect);
    check(m.title === 'Folio Test' && m.author === 'Example Author', 'EPUB metadata');
    check(m.pages > 3 && toc[0].page === 1 && toc[1].page === m.pages, 'EPUB pagination and chapter destinations');
    check(t.str.includes('Hello Folio.') && t.lines.length > 0, 'EPUB named entities and positioned text');
    const c = await renderPageToCanvas(doc, 1, 240, 336);
    check(c.getContext('2d').getImageData(0, 0, c.width, c.height).data.some((v,i) => i%4 !== 3 && v < 100), 'EPUB rendered text');
    const reopened = await openDocument(bytes, 'epub');
    try { check(reopened.numPages === m.pages && (await readPage(reopened,1)).str === t.str, 'EPUB stable pagination when reopened'); }
    finally { reopened.destroy(); }
  } finally { doc.destroy(); }
}
async function testFile(file) {
  const format = formatOf(file);
  if (!format) throw new Error('Unsupported file');
  const doc = await openDocument(await file.arrayBuffer(), format);
  try {
    const m = await readMeta(doc, file.name);
    const c = await renderPageToCanvas(doc, 1, 240, 336);
    check(m.pages > 0 && c.width === 240, file.name + ': open and render');
    const text = await readPage(doc, 1);
    const toc = await readOutline(doc);
    out('  ' + m.pages + ' pages · ' + toc.length + ' outline entries · ' + text.str.length + ' characters on page 1');
    document.querySelector('#preview').replaceChildren(c);
  } finally { doc.destroy(); }
}
document.querySelector('input').addEventListener('change', async e => {
  for (const f of e.target.files) {
    try { await testFile(f); } catch (err) { out('FAIL — ' + f.name + ': ' + err.message); }
  }
});
(async () => {
  try {
    check(formatOf({name:'book.EPUB'}) === 'epub' && formatOf({name:'scan.DJV'}) === 'djvu' &&
      formatOf({name:'paper.PDF'}) === 'pdf' && !formatOf({name:'image.png'}), 'File format detection');
    await testEpub();
    out('Select your own PDF / EPUB / DjVu files to verify their decoding. The test does not modify your library.');
  } catch (e) { out('FAIL — ' + e.message); throw e; }
})();

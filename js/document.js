// All reader entry points open through here. PDF is the original backend;
// EPUB and DjVu expose the same small paginated-document interface.
import { openPdf } from './pdfdoc.js';
import { bookFormat } from './formats.js';

export async function openDocument(bytes, format = 'pdf') {
  if (format === 'pdf') return openPdf(bytes);
  if (format === 'epub') return (await import('./epubdoc.js')).openEpub(bytes);
  if (format === 'djvu') return (await import('./djvudoc.js')).openDjvu(bytes);
  throw new Error('Unsupported book format.');
}

export async function openStoredDocument(blob, meta) {
  if (!blob) throw new Error('The original book file is missing.');
  return openDocument(await blob.arrayBuffer(), bookFormat(meta, blob));
}

// An upright page, expressed in PDF-style coordinates for Folio's text layer.
export function viewport(width, height, scale = 1) {
  return { width: width * scale, height: height * scale, scale, transform: [scale, 0, 0, -scale, 0, height * scale] };
}

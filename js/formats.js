// File formats supported by the shelf, file picker, and backup.
export const TYPES = {
  pdf: 'application/pdf',
  epub: 'application/epub+zip',
  djvu: 'image/vnd.djvu',
};

export function formatOf(file = {}) {
  const name = file.fileName || file.name || '';
  const ext = name.match(/\.(pdf|epub|djvu?)$/i)?.[1].toLowerCase();
  if (file.format && Object.hasOwn(TYPES, file.format)) return file.format;
  if (ext) return ext === 'djv' ? 'djvu' : ext;
  const type = (file.type || '').toLowerCase().split(';')[0];
  if (type === TYPES.pdf) return 'pdf';
  if (type === TYPES.epub) return 'epub';
  if (type === TYPES.djvu || type === 'image/x-djvu' || type === 'application/x-djvu') return 'djvu';
  return null;
}

export const bookFormat = (meta, blob) => formatOf(meta) || formatOf(blob) || 'pdf';
export const mimeFor = (format) => TYPES[format] || TYPES.pdf;
export const stem = (name) => (name || 'book').replace(/\.(pdf|epub|djvu?)$/i, '');

// Legacy PDF fingerprints are deliberately unchanged. The other formats are keyed by their bytes.
export async function fingerprint(doc, bytes, format, size) {
  if (format === 'pdf') return `${doc.fingerprints?.[0] || ''}:${size}`;
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return format + ':' + Array.from(hash, b => b.toString(16).padStart(2, '0')).join('') + ':' + size;
}

// A private, authenticated loopback connection. No browser-side file database.
let token;
let writes = Promise.resolve();
export async function session() {
  const res = await fetch('/api/session', { cache: 'no-store' });
  if (!res.ok) throw new Error('Start Folio using Start-Folio.cmd (or node folio-local.cjs).');
  const data = await res.json();
  if (!data.token || typeof data.settings !== 'object') throw new Error('Folio local service is not running.');
  token = data.token;
  return data;
}
async function request(path, body, kind = 'json', allowMissing = false, keepalive = true) {
  if (!token) throw new Error('Folio local service is not connected.');
  const headers = { 'X-Folio-Token': token };
  const options = { headers, cache:'no-store' };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    options.method = 'POST';
    options.body = body;
    // Small updates can finish if the tab is being closed.
    options.keepalive = keepalive && new Blob([body]).size < 56 * 1024;
  }
  const res = await fetch('/api' + path, options);
  if (allowMissing && res.status === 404) return null;
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || 'Local file service failed (' + res.status + ')');
  }
  return kind === 'blob' ? res.blob() : res.json();
}
export async function read(path, kind, allowMissing) {
  await writes;
  return request(path, undefined, kind, allowMissing);
}
export function write(path, data = {}, keepalive = true) {
  const body = JSON.stringify(data); // snapshot before the caller mutates its object
  const operation = writes.then(() => request(path, body, 'json', false, keepalive));
  // Do not poison later writes after an error. Always signal the app.
  writes = operation.catch(error => {
    console.error('Folio data write failed:', error);
    window.dispatchEvent(new CustomEvent('folio-storage-error', {detail:error.message}));
  });
  return operation;
}
export const flush = () => writes;
export function pick(kind) {
  return request('/pick', JSON.stringify({kind}), 'json', false, false).then(rows => rows.map(row => new LinkedFile(row)));
}
class LinkedFile {
  constructor(row) { Object.assign(this, row); }
  async arrayBuffer() {
    return (await request('/selection/' + encodeURIComponent(this.token) + '/file', undefined, 'blob')).arrayBuffer();
  }
}

// Rendered scan pages are cached only in memory, never in the application
// data or browser database. Original file bytes stay in their original folder.
const entries = new Map();
const LIMIT = 100 * 1024 * 1024;
let total = 0;
const key = (id, page, h) => [id,page,h].join('|');
function remove(k) {
  const item = entries.get(k);
  if (item) { total -= item.blob.size; entries.delete(k); }
}
export async function list(id) {
  return new Map([...entries.values()].filter(e => e.id === id).map(e => [e.page,e.h]));
}
export async function get(id,page,h) {
  const k = key(id,page,h), value = entries.get(k);
  if (!value) return null;
  entries.delete(k); entries.set(k,value);
  return value.blob;
}
export async function put(id,page,h,blob) {
  for (const [k,e] of entries) if (e.id === id && e.page === page) remove(k);
  if (blob.size > LIMIT) return false;
  entries.set(key(id,page,h), {id,page,h,blob}); total += blob.size;
  await trim();
  return true;
}
export async function drop(id) {
  for (const [k,e] of entries) if (e.id === id) remove(k);
}
export async function trim() {
  while (total > LIMIT && entries.size) remove(entries.keys().next().value);
}

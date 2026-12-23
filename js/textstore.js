// Search text and thumbnails are derived, temporary data. Do not persist them.
const text = new Map(), thumbs = new Map();
const MAX_BOOKS = 8, MAX_THUMBS = 300;
export async function getText(id) {
  const pages = text.get(id);
  if (pages) { text.delete(id); text.set(id,pages); }
  return pages || null;
}
export async function putText(id,pages) {
  text.delete(id); text.set(id,pages);
  while (text.size > MAX_BOOKS) text.delete(text.keys().next().value);
}
export async function getThumbs(id) {
  return new Map([...thumbs.values()].filter(t => t.id === id).map(t => [t.n,t.blob]));
}
export async function putThumb(id,n,blob) {
  const key = id + '|' + n;
  thumbs.delete(key); thumbs.set(key,{id,n,blob});
  while (thumbs.size > MAX_THUMBS) thumbs.delete(thumbs.keys().next().value);
}
export async function drop(id) {
  text.delete(id);
  for (const [key, item] of thumbs) if (item.id === id) thumbs.delete(key);
}

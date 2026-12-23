// Metadata-only backups: originals are never copied into the app or archive.
// An old Folio v1 archive can be imported without extracting its book files;
// its bytes are hashed only to permit a safe relink to an existing original.
import { loadShelves, saveShelves } from './arrange.js';
import { fromOf, relay } from './leaves.js';
import * as store from './store.js';
import { formatOf } from './formats.js';
import { preferences } from './preferences.js';
import { unzip, zip } from './zip.js';

const VERSION = 2;
const NOT_KEPT = /^folio\.(hint\.|test)/;

export async function makeBackup(metas, step = () => {}) {
  await store.flush();
  const books = [], files = [], marks = {};
  for (let i = 0; i < metas.length; i++) {
    const m = metas[i];
    step(i, metas.length, m.title);
    const { sourceAvailable, sourceStatus, shortcut, ...record } = m;
    books.push(record);
    const cover = await store.getCover(m.id);
    if (cover) files.push({ name: `covers/${m.id}.jpg`, blob: cover, title: m.title });
    const its = await store.getMarks(m.id);
    if (its.size) marks[m.id] = [...its];
  }
  const settings = {};
  for (let i = 0; i < preferences.length; i++) {
    const k = preferences.key(i);
    if (k.startsWith('folio.') && !NOT_KEPT.test(k)) settings[k] = preferences.getItem(k);
  }
  const made = new Date();
  const manifest = { folio: VERSION, mode: 'references', made: made.toISOString(), books, marks, shelves: loadShelves(), settings };
  const json = new Blob([JSON.stringify(manifest)], {type:'application/json'});
  const out = await zip([{name:'library.json', blob:json}, ...files]);
  const day = [made.getFullYear(), made.getMonth()+1, made.getDate()].map(x=>String(x).padStart(2,'0')).join('-');
  return new File([out], `Folio metadata ${day}.zip`, {type:'application/zip'});
}
export async function openBackup(file) {
  try {
    const parts = await unzip(file);
    const json = parts.get('library.json');
    if (!json) return null;
    const lib = JSON.parse(await json.text());
    return lib && [1,2].includes(lib.folio) && Array.isArray(lib.books) ? {parts,lib} : null;
  } catch { return null; }
}

async function hash(blob) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()));
  return Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
}

export async function restoreBackup({parts,lib}, metas, step = () => {}) {
  const fresh = !metas.length;
  const res = {added:[],joined:0,lost:[],settings:false,marked:[]};
  const shelves = loadShelves();
  const shelfOf = new Map();
  const shelfFor = (id,name) => {
    if (!id) return null;
    if (!shelfOf.has(id)) {
      let s = shelves.find(x=>x.id===id) || shelves.find(x=>name && x.name===name);
      if (!s) shelves.push((s={id,name:name || 'Shelf'}));
      shelfOf.set(id,s);
    }
    return shelfOf.get(id);
  };
  if (fresh) for (const s of lib.shelves || []) if (s?.id) shelfFor(s.id,s.name);
  const here = new Map(metas.filter(m=>m.fingerprint).map(m=>[m.fingerprint,m]));
  const ids = new Set(metas.map(m=>m.id));
  let i = 0;
  for (const {file,...was} of lib.books) {
    step(i++,lib.books.length,was.title);
    const marks = new Map((lib.marks || {})[was.id] || []);
    const mine = here.get(was.fingerprint) || metas.find(m=>m.id===was.id && m.size===was.size);
    if (mine) {
      if (await join(mine,was,marks)) res.marked.push(mine.id);
      res.joined++;
      continue;
    }
    const s = shelfFor(was.shelf,was.shelfName);
    const format = formatOf(was) || formatOf({name:file}) || 'pdf';
    const original = lib.folio === 1 && file && parts.get(file);
    const cover = parts.get(`covers/${was.id}.jpg`);
    const meta = { ...was, format, shelf:s?.id || null, shelfName:s?.name || null };
    // Old backups have embedded files but no absolute source path.
    if (lib.folio === 1) {
      meta.sourcePath = null;
      meta.sourceHash = original ? await hash(original) : null;
    }
    if (ids.has(meta.id)) meta.id = 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2,8);
    ids.add(meta.id);
    const saved = await store.restoreBook(meta, cover || null);
    if (!saved.sourceAvailable) res.lost.push(saved.title);
    for (const [page,strokes] of marks) await store.putMarks(saved.id,page,strokes);
    if (saved.fingerprint) here.set(saved.fingerprint,saved);
    res.added.push(saved);
  }
  if (fresh && res.added.length) {
    for (const [k,v] of Object.entries(lib.settings || {})) if (k.startsWith('folio.') && !NOT_KEPT.test(k)) preferences.setItem(k,v);
    res.settings = true;
  }
  saveShelves(shelves);
  await store.flush();
  return res;
}

async function join(mine, was, marks) {
  relay(was, fromOf(mine)); // (its places counted as they are here)
  const flags = new Set([...(mine.bookmarks || []), ...(was.bookmarks || [])]);
  mine.bookmarks = [...flags].sort((a, b) => a - b);
  const names = { ...(was.flagNames || {}), ...(mine.flagNames || {}) };
  if (Object.keys(names).length) mine.flagNames = names;
  if (!mine.own && was.own) mine.own = was.own;
  if ((was.openedAt || 0) > (mine.openedAt || 0)) {
    mine.spread = was.spread;
    mine.openedAt = was.openedAt;
  }
  await store.putBook(mine);
  let added = 0;
  if (marks.size) {
    const have = await store.getMarks(mine.id);
    for (const [page, strokes] of marks)
      if (!have.has(page)) {
        await store.putMarks(mine.id, page, strokes);
        added++;
      }
  }
  return added > 0;
}

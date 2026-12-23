// Synchronous preference reads keep the existing rendering code simple; writes
// are serialized to library-data/settings.json instead of localStorage.
import { session, write } from './local-api.js';

const values = new Map();
export let storageInfo = null;
export async function initialize() {
  const data = await session();
  for (const [key, value] of Object.entries(data.settings)) values.set(key, value);
  storageInfo = data.storage;
}
export const preferences = {
  getItem(key) { return values.get(key) ?? null; },
  setItem(key, value) {
    value = String(value);
    if (values.get(key) === value) return;
    values.set(key, value);
    write('/settings', {key, value}).catch(() => {});
  },
  get length() { return values.size; },
  key(index) { return [...values.keys()][index] ?? null; },
};

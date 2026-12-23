// Folder edition persistence: JSON, cover thumbnails and original-file links
// live in library-data/ next to the application. Original books are read only.
import { read, write, flush } from './local-api.js';
import { drop } from './pagestore.js';
import { drop as dropText } from './textstore.js';

const idPath = id => '/books/' + encodeURIComponent(id);
async function coverBase64(blob) {
  if (!blob) return null;
  return await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
export const persist = async () => true;
export const listBooks = () => read('/books');
export const putBook = book => write('/update', {meta:book});
export const putBooks = books => books.length ? write('/update-many', {books}) : Promise.resolve();
export async function addBook(book, file, cover) {
  if (!file?.token) throw new Error('Select the original book using the local file picker.');
  return write('/books', {meta:book, token:file.token, cover:await coverBase64(cover)});
}
export async function restoreBook(book, cover) {
  return write('/restore', {meta:book, cover:await coverBase64(cover)});
}
export const getFile = id => read(idPath(id) + '/file', 'blob');
export const getCover = id => read(idPath(id) + '/cover', 'blob', true);
export async function deleteBook(id) {
  await write(idPath(id) + '/delete');
  await Promise.all([drop(id),dropText(id)]);
}
export async function getMarks(id) { return new Map(await read(idPath(id) + '/marks')); }
export const putMarks = (id,page,strokes) => write(idPath(id) + '/marks', {page, strokes:strokes || []});
export async function countMarks() { return new Map(await read('/mark-counts')); }
export async function relink(id,file) {
  const result = await write(idPath(id) + '/relink', {token:file.token});
  await Promise.all([drop(id),dropText(id)]);
  return result;
}
export async function relinkFolder() {
  // The folder picker is allowed time to stay open; don't send a keepalive request.
  const result = await write('/relink-folder', {}, false);
  for (const book of result.linked) await Promise.all([drop(book.id),dropText(book.id)]);
  return result;
}
export const revealOriginal = id => write(idPath(id) + '/reveal');
export const openData = () => write('/open-data');
export const storageInfo = () => read('/storage');
export { flush };

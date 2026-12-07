// Плейлисты профиля. Blob хранится в IndexedDB и читается только при воспроизведении или отправке.
let opened;
function database() {
  if (!opened) opened = new Promise((resolve, reject) => {
    const req = indexedDB.open('som-music', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('lists', { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => { opened = null; reject(req.error); };
  });
  return opened;
}
async function transaction(mode, action) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('lists', mode);
    const req = action(tx.objectStore('lists'));
    tx.oncomplete = () => resolve(req.result);
    tx.onabort = () => reject(tx.error || new Error('Плейлист не сохранился'));
  });
}
export const readLists = () => transaction('readonly', (s) => s.getAll());
export const saveList = (list) => transaction('readwrite', (s) => s.put(list));
export const deleteList = (id) => transaction('readwrite', (s) => s.delete(id));
export const newList = (name) => ({ id: crypto.randomUUID(), name: title(name), tracks: [] });
const title = (s) => String(s || '').replace(/[\x00-\x1f]/g, ' ').trim().slice(0, 100) || 'Без названия';
export const track = (name, blob) => ({ id: crypto.randomUUID(), name: title(name), blob });
const MAGIC = 'SOMMUS1\n';
const MAX = 64 * 1024 * 1024; // предел просмотра вложения в ядре
const mimeTypes = new Set(['audio/mpeg','audio/mp3','audio/ogg','audio/opus','audio/flac','audio/x-flac','audio/wav','audio/x-wav','audio/wave','audio/vnd.wave','audio/mp4','audio/x-m4a','audio/aac','audio/webm']);
export function audioFile(file) {
  const ext = file.name.split('.').pop().toLowerCase();
  const type = mimeTypes.has(file.type) ? file.type : ({ mp3:'audio/mpeg', ogg:'audio/ogg', opus:'audio/ogg', flac:'audio/flac', wav:'audio/wav', m4a:'audio/mp4', aac:'audio/aac', webm:'audio/webm' })[ext];
  if (!type || !file.size) throw new Error('Выберите аудиофайл: ' + file.name);
  return track(file.name, file.slice(0, file.size, type));
}
export function packList(list) {
  if (!list.tracks.length) throw new Error('Сначала добавьте музыку в плейлист');
  const tracks = list.tracks.map(({ name, blob }) => ({ name, size: blob.size, type: blob.type }));
  const header = new TextEncoder().encode(JSON.stringify({ name: list.name, tracks }));
  if (header.length > 1024 * 1024 || tracks.reduce((n, t) => n + t.size, header.length + 12) > MAX) throw new Error('Для отправки в чат плейлист должен занимать до 64 МБ');
  const size = new DataView(new ArrayBuffer(4));
  size.setUint32(0, header.length, true);
  return new Blob([MAGIC, size, header, ...list.tracks.map((t) => t.blob)]);
}
export async function unpackList(file) {
  const invalid = () => new Error('Не удалось прочитать файл плейлиста');
  if (file.size < 12 || file.size > MAX) throw invalid();
  const prefix = await file.slice(0, 12).arrayBuffer();
  if (new TextDecoder().decode(prefix.slice(0, 8)) !== MAGIC) throw invalid();
  const bytes = new DataView(prefix).getUint32(8, true);
  let offset = 12 + bytes;
  if (bytes > 1024 * 1024 || offset > file.size) throw invalid();
  const meta = JSON.parse(await file.slice(12, offset).text());
  if (!Array.isArray(meta?.tracks) || !meta.tracks.length) throw invalid();
  const list = newList(meta.name);
  for (const t of meta.tracks) {
    if (!mimeTypes.has(t?.type) || !Number.isSafeInteger(t.size) || t.size <= 0 || offset + t.size > file.size) throw invalid();
    list.tracks.push(track(t.name, file.slice(offset, offset + t.size, t.type)));
    offset += t.size;
  }
  if (offset !== file.size) throw invalid();
  return list;
}

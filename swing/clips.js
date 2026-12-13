// Swing clips saved on the device (IndexedDB), so past swings can be replayed with their
// pose overlay. One record per swing, keyed "<sessionId>:<swing number>".

const DB = 'fvr-clips', ST = 'clips';
let dbp = null;

function open() {
  dbp ||= new Promise((res, rej) => {
    const q = indexedDB.open(DB, 1);
    q.onupgradeneeded = () => q.result.createObjectStore(ST);
    q.onsuccess = () => res(q.result);
    q.onerror = () => rej(q.error);
  });
  return dbp;
}
async function tx(mode, fn) {
  const d = await open();
  return new Promise((res, rej) => {
    const t = d.transaction(ST, mode);
    const req = fn(t.objectStore(ST));
    t.oncomplete = () => res(req ? req.result : undefined);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error);
  });
}
const key = (sid, i) => `${sid}:${String(i).padStart(4, '0')}`;
const range = (sid) => IDBKeyRange.bound(sid + ':', sid + ':￿');
export const swingNo = (k) => +k.split(':')[1];
export const sessionOf = (k) => k.split(':')[0];

export const put = (sid, i, rec) => tx('readwrite', (s) => s.put(rec, key(sid, i)));
export const get = (sid, i) => tx('readonly', (s) => s.get(key(sid, i)));
export const del = (sid, i) => tx('readwrite', (s) => s.delete(key(sid, i)));
export const keys = (sid) => tx('readonly', (s) => s.getAllKeys(sid ? range(sid) : undefined));
export const delSession = (sid) => tx('readwrite', (s) => s.delete(range(sid)));
export const clearAll = () => tx('readwrite', (s) => s.clear());

// Count and total size. Blobs read back from IndexedDB are file-backed, so this doesn't
// load the videos into memory.
export async function usage() {
  const all = await tx('readonly', (s) => s.getAll());
  return { n: all.length, bytes: all.reduce((a, r) => a + (r?.blob?.size || 0), 0) };
}

// Ask the browser not to evict our data under storage pressure (best effort).
let asked = false;
export function persist() {
  if (asked) return;
  asked = true;
  try { navigator.storage?.persist?.(); } catch {}
}

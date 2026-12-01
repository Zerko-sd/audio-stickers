// Keeps the latest sticker in IndexedDB so the WhatsApp Web popup can send it.
import type {StickerResult} from './sticker/convert';

export type SavedSticker = StickerResult & {name: string; createdAt: number};

function open() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('audio-stickers', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('stickers');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const request = action(db.transaction('stickers', mode).objectStore('stickers'));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

export const saveLatest = (sticker: SavedSticker) => run('readwrite', store => store.put(sticker, 'latest'));
export const loadLatest = () => run<SavedSticker | undefined>('readonly', store => store.get('latest'));

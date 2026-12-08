// IndexedDB persistence via idb-keyval: one store for list documents, one for
// image blobs (so list docs stay small and images are stored once).
import { createStore, get, set, del, values, keys } from 'idb-keyval';
import type { TierListDoc } from '../types';

const listStore = createStore('tierlist-lists', 'lists');
const imageStore = createStore('tierlist-images', 'images');

export interface StoredImage {
  blob: Blob;
  width: number;
  height: number;
}

export const db = {
  getList: (id: string) => get<TierListDoc>(id, listStore),
  putList: (doc: TierListDoc) => set(doc.id, doc, listStore),
  deleteList: (id: string) => del(id, listStore),
  allLists: () => values<TierListDoc>(listStore),

  getImage: (id: string) => get<StoredImage>(id, imageStore),
  putImage: (id: string, img: StoredImage) => set(id, img, imageStore),
  deleteImage: (id: string) => del(id, imageStore),
  imageIds: () => keys<string>(imageStore),
};

const LAST_KEY = 'tierlist:lastListId';
export const lastListId = {
  get: () => {
    try {
      return localStorage.getItem(LAST_KEY);
    } catch {
      return null;
    }
  },
  set: (id: string) => {
    try {
      localStorage.setItem(LAST_KEY, id);
    } catch {
      /* ignore */
    }
  },
};

/** Delete image blobs no longer referenced by any list. */
export async function collectGarbageImages() {
  const lists = await db.allLists();
  const used = new Set(lists.flatMap((l) => Object.values(l.items).map((i) => i.imageId)));
  for (const id of await db.imageIds()) if (!used.has(id)) await db.deleteImage(id);
}

// In-memory cache of object URLs for stored image blobs. Components read it
// synchronously via useImage(); loading happens when a list is opened or an
// image is added.
import { useSyncExternalStore } from 'react';
import { db, type StoredImage } from './db';
import { uid } from '../lib/ids';

export interface ImageEntry {
  url: string;
  width: number;
  height: number;
}

const cache = new Map<string, ImageEntry>();
const listeners = new Set<() => void>();
let version = 0;
const emit = () => {
  version++;
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => (listeners.add(l), () => listeners.delete(l));

export function useImage(id: string | undefined): ImageEntry | undefined {
  useSyncExternalStore(subscribe, () => version);
  return id ? cache.get(id) : undefined;
}

export function getImage(id: string) {
  return cache.get(id);
}

/** Ids currently showing a remote preview while their blob downloads. */
const previews = new Set<string>();

function remember(id: string, img: StoredImage) {
  if (cache.has(id) && !previews.has(id)) return;
  previews.delete(id);
  cache.set(id, { url: URL.createObjectURL(img.blob), width: img.width, height: img.height });
}

/** Show a remote URL (e.g. an already-loaded thumbnail) under this id until its blob is stored. */
export function showPreview(id: string, url: string, width = 2, height = 3) {
  previews.add(id);
  cache.set(id, { url, width, height });
  emit();
}

/** Load images for these ids into the cache (missing ones are skipped). */
export async function loadImages(ids: string[]) {
  const missing = ids.filter((id) => !cache.has(id));
  const recs = await Promise.all(missing.map((id) => db.getImage(id)));
  recs.forEach((r, i) => r && remember(missing[i], r));
  if (missing.length) emit();
}

const MAX_DIM = 1600;

/** Decode a blob, downscale very large images, store it and return its id. */
export async function storeImageBlob(blob: Blob, id = uid('i_')): Promise<string> {
  let bmp = await createImageBitmap(blob);
  let out = blob;
  if (Math.max(bmp.width, bmp.height) > MAX_DIM) {
    const s = MAX_DIM / Math.max(bmp.width, bmp.height);
    const canvas = new OffscreenCanvas(Math.round(bmp.width * s), Math.round(bmp.height * s));
    canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    out = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 });
    bmp.close();
    bmp = await createImageBitmap(out);
  }
  const rec: StoredImage = { blob: out, width: bmp.width, height: bmp.height };
  bmp.close();
  await db.putImage(id, rec);
  remember(id, rec);
  emit();
  return id;
}

/** Download a remote cover (its host must allow cross-origin requests) and store it. */
export async function storeImageFromUrl(url: string, id?: string): Promise<string> {
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Image download failed (${res.status})`);
    return await storeImageBlob(await res.blob(), id);
  } catch (e) {
    if (id && previews.delete(id)) {
      cache.delete(id);
      emit();
    }
    throw e;
  }
}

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

/** Ids currently showing a preview (a data or remote URL) while their blob is stored. */
const previews = new Set<string>();

/** Wait until a URL is decoded, so swapping it into a shown <img> doesn't flash. */
async function decoded(url: string) {
  const img = new Image();
  img.src = url;
  await img.decode().catch(() => {});
}

/** Put a stored image in the cache. `replace` swaps out a stored one too (once the new one is decoded). */
async function remember(id: string, img: StoredImage, replace = false) {
  const old = cache.get(id);
  const preview = previews.has(id);
  if (old && !preview && !replace) return;
  const url = URL.createObjectURL(img.blob);
  if (old) await decoded(url);
  previews.delete(id);
  cache.set(id, { url, width: img.width, height: img.height });
  if (old && !preview && old.url.startsWith('blob:')) URL.revokeObjectURL(old.url);
}

/** Show a URL (e.g. the thumbnail the sidebar already shows) under this id until its blob is stored. */
export function showPreview(id: string, url: string, width = 2, height = 3) {
  previews.add(id);
  cache.set(id, { url, width, height });
  emit();
}

/** Load images for these ids into the cache (missing ones are skipped). */
export async function loadImages(ids: string[]) {
  const missing = ids.filter((id) => !cache.has(id));
  const recs = await Promise.all(missing.map((id) => db.getImage(id)));
  await Promise.all(recs.map((r, i) => r && remember(missing[i], r)));
  if (missing.length) emit();
}

/**
 * A copy of an image the page has already loaded (loaded with CORS), taken
 * without any network request; null if it isn't loaded or can't be read.
 */
export function snapshot(img: HTMLImageElement | null | undefined): ImageEntry | null {
  if (!img?.complete || !img.naturalWidth) return null;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    canvas.getContext('2d')!.drawImage(img, 0, 0);
    return { url: canvas.toDataURL('image/jpeg', 0.95), width: canvas.width, height: canvas.height };
  } catch {
    return null; // a cross-origin image loaded without CORS
  }
}

const MAX_DIM = 1600;

/**
 * Decode a blob, downscale very large images and store it under `id`. With
 * `ifWiderThan`, an image no wider than that is not stored (returns false): a
 * replacement that wouldn't be sharper.
 */
async function store(blob: Blob, id: string, ifWiderThan = 0): Promise<boolean> {
  let bmp = await createImageBitmap(blob);
  if (ifWiderThan && bmp.width <= ifWiderThan) {
    bmp.close();
    return false;
  }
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
  await remember(id, rec, true);
  emit();
  return true;
}

/** Store an image blob and return its id. */
export async function storeImageBlob(blob: Blob, id = uid('i_')): Promise<string> {
  await store(blob, id);
  return id;
}

/** Replace a stored image with a sharper version from `url`, quietly: it swaps in once decoded. */
export async function upgradeImage(id: string, url: string, currentWidth: number): Promise<void> {
  await store(await download(url), id, currentWidth);
}

/** Download an image (its host must allow cross-origin requests) as a blob. */
export async function download(url: string): Promise<Blob> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Image download failed (${res.status})`);
  return res.blob();
}

/** Download a remote cover and store it. */
export async function storeImageFromUrl(url: string, id?: string): Promise<string> {
  try {
    return await storeImageBlob(await download(url), id);
  } catch (e) {
    if (id && previews.delete(id)) {
      cache.delete(id);
      emit();
    }
    throw e;
  }
}

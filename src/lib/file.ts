// Export/import a list as a single portable .json file with images embedded
// as data URLs.
import type { TierListDoc } from '../types';
import { db } from '../store/db';
import { storeImageBlob } from '../store/images';
import { uid } from './ids';
import { migrateDoc } from './defaults';

interface ExportFile {
  format: 'tierlist';
  version: 1;
  exportedAt: string;
  list: TierListDoc;
  images: Record<string, string>; // imageId -> data URL
}

const blobToDataUrl = (b: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as string);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(b);
  });

export function downloadBlob(blob: Blob, filename: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

export const safeFilename = (s: string) => s.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'tier-list';

export async function exportListFile(doc: TierListDoc) {
  const images: Record<string, string> = {};
  for (const item of Object.values(doc.items)) {
    if (images[item.imageId]) continue;
    const rec = await db.getImage(item.imageId);
    if (rec) images[item.imageId] = await blobToDataUrl(rec.blob);
  }
  const file: ExportFile = { format: 'tierlist', version: 1, exportedAt: new Date().toISOString(), list: doc, images };
  downloadBlob(new Blob([JSON.stringify(file)], { type: 'application/json' }), `${safeFilename(doc.title)}.tierlist.json`);
}

/** Parse an exported file and return a new list doc (fresh ids) with images stored. */
export async function importListFile(file: File): Promise<TierListDoc> {
  const data = JSON.parse(await file.text()) as ExportFile;
  if (data?.format !== 'tierlist' || !data.list?.tiers) throw new Error('Not a tier list file');
  const list = migrateDoc(data.list);
  const imageMap = new Map<string, string>();
  for (const [oldId, dataUrl] of Object.entries(data.images ?? {})) {
    const blob = await (await fetch(dataUrl)).blob();
    imageMap.set(oldId, await storeImageBlob(blob));
  }
  const items: TierListDoc['items'] = {};
  for (const it of Object.values(list.items)) {
    const imageId = imageMap.get(it.imageId);
    if (imageId) items[it.id] = { ...it, imageId };
  }
  const keep = (ids: string[]) => ids.filter((id) => items[id]);
  const now = Date.now();
  return {
    ...list,
    id: uid('l_'),
    items,
    tiers: list.tiers.map((t) => ({ ...t, itemIds: keep(t.itemIds) })),
    pool: keep(list.pool ?? []),
    createdAt: now,
    updatedAt: now,
  };
}

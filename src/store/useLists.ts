// Owns the open list (reducer), the list index, autosave and list switching.
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import type { TierListDoc } from '../types';
import { listReducer, type Action } from './listReducer';
import { collectGarbageImages, db, lastListId } from './db';
import { loadImages } from './images';
import { migrateDoc, newList } from '../lib/defaults';
import { uid } from '../lib/ids';

export interface ListMeta {
  id: string;
  title: string;
  updatedAt: number;
}

const toMeta = (l: TierListDoc): ListMeta => ({ id: l.id, title: l.title, updatedAt: l.updatedAt });

export function useLists() {
  const [doc, dispatch] = useReducer(listReducer, null);
  const [lists, setLists] = useState<ListMeta[]>([]);
  const [ready, setReady] = useState(false);
  const saveTimer = useRef<number | undefined>(undefined);
  const latest = useRef<TierListDoc | null>(null);

  const refreshIndex = useCallback(async () => {
    const all = await db.allLists();
    setLists(all.map(toMeta).sort((a, b) => b.updatedAt - a.updatedAt));
  }, []);

  const open = useCallback(async (stored: TierListDoc) => {
    const d = migrateDoc(stored);
    await loadImages(Object.values(d.items).map((i) => i.imageId));
    dispatch({ type: 'load', doc: d });
    lastListId.set(d.id);
  }, []);

  // Initial load: last opened list, else most recent, else a fresh one.
  // (Guarded so React StrictMode's double effect run can't create two lists.)
  const initStarted = useRef(false);
  useEffect(() => {
    if (initStarted.current) return;
    initStarted.current = true;
    (async () => {
      const all = await db.allLists();
      let d = all.find((l) => l.id === lastListId.get()) ?? all.sort((a, b) => b.updatedAt - a.updatedAt)[0];
      if (!d) {
        d = newList();
        await db.putList(d);
      }
      await open(d);
      await refreshIndex();
      setReady(true);
      collectGarbageImages().catch(() => {});
    })();
  }, [open, refreshIndex]);

  // Debounced autosave.
  useEffect(() => {
    latest.current = doc;
    if (!doc || !ready) return;
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      db.putList(doc).then(() =>
        setLists((ls) => {
          const others = ls.filter((l) => l.id !== doc.id);
          return [toMeta(doc), ...others].sort((a, b) => b.updatedAt - a.updatedAt);
        }),
      );
    }, 300);
  }, [doc, ready]);

  // Flush pending save when the tab is closed/hidden.
  useEffect(() => {
    const flush = () => latest.current && db.putList(latest.current);
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', flush);
    };
  }, []);

  const saveNow = useCallback(async () => {
    window.clearTimeout(saveTimer.current);
    if (latest.current) await db.putList(latest.current);
  }, []);

  const switchTo = useCallback(
    async (id: string) => {
      await saveNow();
      const d = await db.getList(id);
      if (d) await open(d);
      await refreshIndex();
    },
    [open, refreshIndex, saveNow],
  );

  const create = useCallback(
    async (d: TierListDoc = newList('Untitled tier list')) => {
      await saveNow();
      await db.putList(d);
      await open(d);
      await refreshIndex();
    },
    [open, refreshIndex, saveNow],
  );

  const duplicate = useCallback(async () => {
    if (!latest.current) return;
    const now = Date.now();
    await create({ ...structuredClone(latest.current), id: uid('l_'), title: `${latest.current.title} (copy)`, createdAt: now, updatedAt: now });
  }, [create]);

  const remove = useCallback(async () => {
    if (!latest.current) return;
    window.clearTimeout(saveTimer.current);
    await db.deleteList(latest.current.id);
    const rest = (await db.allLists()).sort((a, b) => b.updatedAt - a.updatedAt);
    const next = rest[0] ?? newList();
    if (!rest.length) await db.putList(next);
    await open(next);
    await refreshIndex();
    collectGarbageImages().catch(() => {});
  }, [open, refreshIndex]);

  return { doc, dispatch: dispatch as (a: Action) => void, lists, ready, switchTo, create, duplicate, remove };
}

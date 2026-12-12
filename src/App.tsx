import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  pointerWithin,
  rectIntersection,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragMoveEvent,
  type DragOverEvent,
  type DragStartEvent,
  type Over,
} from '@dnd-kit/core';
import { sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { providerClient, providers, type SearchResult } from './api/provider';
import { DisplayMenu } from './components/DisplayMenu';
import { EditableText } from './components/EditableText';
import { ItemEditor } from './components/ItemEditor';
import { ItemView } from './components/ItemView';
import { ListMenu } from './components/ListMenu';
import { Sidebar, type ResultDragData } from './components/Sidebar';
import { TierRow } from './components/TierRow';
import { PRESET_COLORS, newList } from './lib/defaults';
import { exportPng } from './lib/exportPng';
import { exportListFile, importListFile } from './lib/file';
import { uid } from './lib/ids';
import { showPreview, snapshot, storeImageBlob, storeImageFromUrl, upgradeImage, type ImageEntry } from './store/images';
import { POOL, containerItems, findContainer } from './store/listReducer';
import { useLists } from './store/useLists';
import type { Item, TierListDoc } from './types';

type Active = { type: 'item'; id: string } | { type: 'result'; result: SearchResult; preview: ImageEntry | null } | null;

/** Prefer item hits under the pointer; fall back to the container. */
const collision: CollisionDetection = (args) => {
  const hits = pointerWithin(args);
  const list = hits.length ? hits : rectIntersection(args);
  const trash = list.find((h) => h.id === 'trash');
  if (trash) return [trash];
  const item = list.find((h) => !String(h.id).startsWith('c:'));
  return item ? [item] : list.slice(0, 1);
};

export default function App() {
  const { doc, dispatch, lists, ready, switchTo, create, duplicate, remove } = useLists();
  const [active, setActive] = useState<Active>(null);
  /** A dragged search result's placeholder in a tier (shows where it will land). */
  const [ghost, setGhost] = useState<{ item: Item; result: SearchResult; preview: ImageEntry | null } | null>(null);
  /** Where the placeholder was last put ("container:index"), set at once: drag events can outrun re-renders. */
  const ghostAt = useRef<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [renameSignal, setRenameSignal] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  const importInput = useRef<HTMLInputElement>(null);
  const dragSnapshot = useRef<TierListDoc | null>(null);
  // Covers download in parallel but are added in click order.
  const pending = useRef(new Set<string>());

  const category = doc?.category ?? 'books';
  const provider = useMemo(() => providerClient(category), [category]);
  const info = providers.find((p) => p.id === category);
  /** The dragged item started in the upload pool (dropping it on the sidebar doesn't remove it). */
  const [dragFromPool, setDragFromPool] = useState(false);

  useEffect(() => {
    if (doc) document.title = `${doc.title} · Tier List`;
  }, [doc?.title]); // eslint-disable-line react-hooks/exhaustive-deps

  const notify = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((t) => (t === msg ? null : t)), 2800);
  }, []);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  if (!doc || !ready) return <div className="loading">Loading…</div>;

  const isAdded = (r: SearchResult) => Object.values(doc.items).some((i) => (i.source?.id ? i.source.id === r.id : i.source?.url === r.image));

  /** A list item for a result, showing the cover the sidebar already shows (`preview`, a copy of its pixels) until it is stored. */
  const itemFor = (r: SearchResult, preview: ImageEntry | null): Item => {
    const imageId = uid('i_');
    if (preview) showPreview(imageId, preview.url, preview.width, preview.height);
    else showPreview(imageId, r.thumb ?? r.image);
    return {
      id: uid('it_'),
      title: r.title,
      subtitle: r.subtitle,
      imageId,
      source: {
        provider: provider.id,
        id: r.id,
        altRef: r.altRef,
        url: r.image,
      },
    };
  };

  /**
   * Store a placed result's cover: the copy of what the sidebar showed at
   * once, then, quietly in the background, the full-size cover (it swaps in
   * once loaded; if it can't be loaded, the sidebar's copy stays).
   */
  const addCover = async (item: Item, r: SearchResult, preview: ImageEntry | null) => {
    pending.current.add(r.id);
    try {
      if (preview) {
        await storeImageBlob(await (await fetch(preview.url)).blob(), item.imageId);
        if (r.thumb && r.thumb !== r.image) await upgradeImage(item.imageId, r.image, preview.width).catch(() => {});
      } else {
        await storeImageFromUrl(r.image, item.imageId);
      }
    } catch (e) {
      dispatch({ type: 'removeItem', id: item.id });
      notify(`Could not add cover: ${(e as Error).message}`);
    } finally {
      pending.current.delete(r.id);
    }
  };

  const addFiles = async (files: File[]) => {
    const items: Item[] = [];
    for (const f of files) {
      try {
        items.push({
          id: uid('it_'),
          title: f.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' '),
          imageId: await storeImageBlob(f),
        });
      } catch {
        notify(`Could not read ${f.name}`);
      }
    }
    if (!items.length) return;
    dispatch({ type: 'addItems', items, container: POOL });
  };

  /** Where would a drop over `over` land? */
  const target = (over: Over | null): { container: string; index: number; overItem: boolean } | null => {
    const data = over?.data.current as { type?: string; container?: string } | undefined;
    if (!over || !data) return null;
    if (data.type === 'container' && data.container) {
      return {
        container: data.container,
        index: containerItems(doc, data.container).length,
        overItem: false,
      };
    }
    if (data.type === 'item') {
      const c = findContainer(doc, String(over.id));
      if (c === undefined) return null;
      return {
        container: c,
        index: containerItems(doc, c).indexOf(String(over.id)),
        overItem: true,
      };
    }
    return null;
  };

  const onDragStart = (e: DragStartEvent) => {
    const data = e.active.data.current as ResultDragData | { type: 'item' } | undefined;
    if (data?.type === 'result') {
      const r = data.result;
      const preview = snapshot(data.img());
      setActive({ type: 'result', result: r, preview });
      if (isAdded(r) || pending.current.has(r.id)) notify(`“${r.title}” is already on this list`);
      else setGhost({ item: itemFor(r, preview), result: r, preview });
    }
    else setActive({ type: 'item', id: String(e.active.id) });
    setDragFromPool(findContainer(doc, String(e.active.id)) === POOL);
    dragSnapshot.current = doc;
  };

  /**
   * A dragged search result moves its placeholder to where it would land
   * (before or after the hovered item), like a dragged list item; off the
   * tiers, the placeholder goes away.
   */
  const moveGhost = ({ active: a, over }: DragMoveEvent) => {
    if (!ghost) return;
    const id = ghost.item.id;
    const t = target(over);
    if (!t || t.container === POOL) {
      if (ghostAt.current) dispatch({ type: 'removeItem', id });
      ghostAt.current = null;
      return;
    }
    if (over?.id === id) return;
    const others = containerItems(doc, t.container).filter((x) => x !== id);
    let index = others.length;
    if (t.overItem && over) {
      index = others.indexOf(String(over.id));
      const r = a.rect.current.translated;
      if (r && r.left + r.width / 2 > over.rect.left + over.rect.width / 2) index += 1;
    }
    const at = `${t.container}:${index}`;
    if (at === ghostAt.current) return;
    if (!ghostAt.current) dispatch({ type: 'addItems', items: [ghost.item], container: t.container, index });
    else dispatch({ type: 'moveItem', id, container: t.container, index });
    ghostAt.current = at;
  };

  const onDragOver = (e: DragOverEvent) => {
    const { active: a, over } = e;
    if (a.data.current?.type === 'result') return moveGhost(e);
    const t = target(over);
    if (!t || over?.id === a.id) return;
    const id = String(a.id);
    const from = findContainer(doc, id);
    if (from === t.container) return;
    // Moving into another container: insert before/after the hovered item.
    let index = t.index;
    if (t.overItem && over) {
      const r = a.rect.current.translated;
      if (r && r.left + r.width / 2 > over.rect.left + over.rect.width / 2) index += 1;
    }
    dispatch({ type: 'moveItem', id, container: t.container, index });
  };

  const onDragEnd = ({ active: a, over }: DragEndEvent) => {
    setActive(null);
    if (a.data.current?.type === 'result') {
      // The placeholder, where it is now, becomes the added book.
      if (ghost && ghostAt.current) addCover(ghost.item, ghost.result, ghost.preview);
      ghostAt.current = null;
      setGhost(null);
      return;
    }
    const t = target(over);
    const id = String(a.id);
    if (over?.id === 'trash') return removeItem(id);
    if (t && t.overItem && over?.id !== a.id)
      dispatch({
        type: 'moveItem',
        id,
        container: t.container,
        index: t.index,
      });
  };

  const onDragCancel = () => {
    if (dragSnapshot.current) dispatch({ type: 'load', doc: dragSnapshot.current });
    setActive(null);
    ghostAt.current = null;
    setGhost(null);
  };

  /** Removing an uploaded image from a tier sends it back to the Upload view; anything else is deleted. */
  const removeItem = (id: string) => {
    const uploaded = doc.items[id] && !doc.items[id].source;
    if (uploaded && findContainer(doc, id) !== POOL) dispatch({ type: 'moveItem', id, container: POOL, index: containerItems(doc, POOL).length });
    else dispatch({ type: 'removeItem', id });
  };
  /** Uploaded images have nothing to edit (no other covers), so only books open the editor. */
  const openItem = (id: string) => doc.items[id]?.source && setEditing(id);
  const s = doc.settings;
  const editingItem = editing ? doc.items[editing] : undefined;

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } catch (e) {
      notify(String((e as Error).message ?? e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collision}
      autoScroll={{ threshold: { x: 0, y: 0.08 }, acceleration: 8 }}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragMove={(e) => e.active.data.current?.type === 'result' && moveGhost(e)}
      onDragEnd={onDragEnd}
      onDragCancel={onDragCancel}
    >
      <div className="app">
        <Sidebar
          provider={provider}
          placeholder={info?.searchPlaceholder ?? 'Search…'}
          genres={info?.genres ?? []}
          doc={doc}
          draggingItem={active?.type === 'item' && !dragFromPool}
          draggingUpload={active?.type === 'item' && !doc.items[active.id]?.source}
          onDelete={(id) => dispatch({ type: 'removeItem', id })}
          isAdded={isAdded}
          onFiles={addFiles}
        />

        <main className="main">
          <header className="toolbar">
            <ListMenu
              currentId={doc.id}
              lists={lists}
              onSwitch={switchTo}
              onNew={() => create(newList('Untitled tier list', category))}
              onRename={() => setRenameSignal((n) => n + 1)}
              onDuplicate={duplicate}
              onDelete={() => confirm(`Delete “${doc.title}”? This cannot be undone.`) && remove()}
            />
            <span className="spacer" />
            <DisplayMenu settings={s} onChange={(patch) => dispatch({ type: 'settings', patch })} />
            <button onClick={() => importInput.current?.click()} title="Import a .tierlist.json file as a new list">
              Import
            </button>
            <input
              ref={importInput}
              type="file"
              accept=".json,application/json"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) run('import', async () => create(await importListFile(f)).then(() => notify('List imported')));
              }}
            />
            <button disabled={!!busy} onClick={() => run('export', () => exportListFile(doc))} title="Save this list (with images) as a file">
              {busy === 'export' ? 'Exporting…' : 'Export'}
            </button>
            <button className="primary" disabled={!!busy} onClick={() => run('png', () => exportPng(boardRef.current!, doc.title))}>
              {busy === 'png' ? 'Rendering…' : 'Download image'}
            </button>
          </header>

          <div className="board" ref={boardRef}>
            <h1 className="board-title no-export">
              <EditableText value={doc.title} onChange={(title) => dispatch({ type: 'setTitle', title })} editSignal={renameSignal} />
            </h1>
            <div className="tiers">
              {doc.tiers.map((t, i) => (
                <TierRow
                  key={t.id}
                  tier={t}
                  index={i}
                  count={doc.tiers.length}
                  doc={doc}
                  dispatch={dispatch}
                  ghost={ghost?.item.id}
                  onOpen={openItem}
                  onRemove={removeItem}
                />
              ))}
            </div>
          </div>
          <button
            className="add-tier"
            onClick={() =>
              dispatch({
                type: 'addTier',
                color: PRESET_COLORS[doc.tiers.length % PRESET_COLORS.length],
              })
            }
          >
            + Add tier
          </button>
        </main>
      </div>

      <DragOverlay dropAnimation={null}>
        {active?.type === 'item' && doc.items[active.id] && <ItemView item={doc.items[active.id]} settings={s} className="overlay" />}
        {active?.type === 'result' && (
          <ItemView
            item={{ title: active.result.title, imageId: '' }}
            settings={{
              ...s,
              aspect: s.aspect === 'original' && !active.preview ? 'book' : s.aspect,
              showTitles: false,
            }}
            imageOverride={active.preview ?? { url: active.result.thumb ?? active.result.image, width: 2, height: 3 }}
            className="overlay"
          />
        )}
      </DragOverlay>

      {editingItem && (
        <ItemEditor key={editingItem.id} item={editingItem} provider={provider} dispatch={dispatch} onClose={() => setEditing(null)} onError={notify} />
      )}
      {toast && <div className="toast">{toast}</div>}
    </DndContext>
  );
}

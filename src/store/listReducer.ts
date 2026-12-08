import type { DisplaySettings, Item, Tier, TierListDoc } from '../types';
import { uid } from '../lib/ids';
import { PRESET_COLORS } from '../lib/defaults';

/** A container is a tier id, or POOL (uploaded items not placed yet). */
export type ContainerId = string;
export const POOL = 'pool';

export type Action =
  | { type: 'load'; doc: TierListDoc }
  | { type: 'setTitle'; title: string }
  | { type: 'addItems'; items: Item[]; container: ContainerId; index?: number }
  | { type: 'updateItem'; id: string; patch: Partial<Item> }
  | { type: 'removeItem'; id: string }
  | { type: 'moveItem'; id: string; container: ContainerId; index: number }
  | { type: 'addTier'; color: string }
  | { type: 'updateTier'; id: string; patch: Partial<Pick<Tier, 'name' | 'color'>> }
  | { type: 'deleteTier'; id: string }
  | { type: 'moveTier'; id: string; delta: number }
  | { type: 'settings'; patch: Partial<DisplaySettings> };

export function containerItems(doc: TierListDoc, c: ContainerId): string[] {
  if (c === POOL) return doc.pool ?? [];
  return doc.tiers.find((t) => t.id === c)?.itemIds ?? [];
}

export function findContainer(doc: TierListDoc, itemId: string): ContainerId | undefined {
  if (doc.pool?.includes(itemId)) return POOL;
  return doc.tiers.find((t) => t.itemIds.includes(itemId))?.id;
}

/** Return a doc with `fn` applied to one container's id array. */
function editContainer(doc: TierListDoc, c: ContainerId, fn: (ids: string[]) => string[]): TierListDoc {
  if (c === POOL) return { ...doc, pool: fn(doc.pool ?? []) };
  return { ...doc, tiers: doc.tiers.map((t) => (t.id === c ? { ...t, itemIds: fn(t.itemIds) } : t)) };
}

function without(doc: TierListDoc, id: string): TierListDoc {
  return {
    ...doc,
    pool: doc.pool?.filter((x) => x !== id),
    tiers: doc.tiers.map((t) => (t.itemIds.includes(id) ? { ...t, itemIds: t.itemIds.filter((x) => x !== id) } : t)),
  };
}

const insertAt = (arr: string[], index: number | undefined, ...vals: string[]) => {
  const i = index === undefined ? arr.length : Math.max(0, Math.min(index, arr.length));
  return [...arr.slice(0, i), ...vals, ...arr.slice(i)];
};

function reduce(doc: TierListDoc, a: Action): TierListDoc {
  switch (a.type) {
    case 'load':
      return a.doc;
    case 'setTitle':
      return { ...doc, title: a.title };
    case 'addItems': {
      const items = { ...doc.items };
      a.items.forEach((it) => (items[it.id] = it));
      let next: TierListDoc = { ...doc, items };
      if (a.container === POOL) return editContainer(next, POOL, (ids) => insertAt(ids, a.index, ...a.items.map((i) => i.id)));
      // Unknown/missing container -> top tier (created if the list has no tiers).
      if (!next.tiers.length) next = { ...next, tiers: [{ id: uid('t_'), name: 'New tier', color: PRESET_COLORS[0], itemIds: [] }] };
      const target = next.tiers.some((t) => t.id === a.container) ? a.container : next.tiers[0].id;
      return editContainer(next, target, (ids) => insertAt(ids, a.index, ...a.items.map((i) => i.id)));
    }
    case 'updateItem':
      return doc.items[a.id] ? { ...doc, items: { ...doc.items, [a.id]: { ...doc.items[a.id], ...a.patch } } } : doc;
    case 'removeItem': {
      const { [a.id]: _gone, ...items } = doc.items;
      return { ...without(doc, a.id), items };
    }
    case 'moveItem': {
      const from = findContainer(doc, a.id);
      if (from === undefined) return doc;
      const src = containerItems(doc, from);
      if (from === a.container && src.indexOf(a.id) === a.index) return doc;
      return editContainer(without(doc, a.id), a.container, (ids) => insertAt(ids, a.index, a.id));
    }
    case 'addTier':
      return { ...doc, tiers: [...doc.tiers, { id: uid('t_'), name: 'New tier', color: a.color, itemIds: [] }] };
    case 'updateTier':
      return { ...doc, tiers: doc.tiers.map((t) => (t.id === a.id ? { ...t, ...a.patch } : t)) };
    case 'deleteTier': {
      const tier = doc.tiers.find((t) => t.id === a.id);
      if (!tier) return doc;
      // Deleting a tier deletes its items too (the UI confirms first).
      const items = { ...doc.items };
      tier.itemIds.forEach((id) => delete items[id]);
      return { ...doc, items, tiers: doc.tiers.filter((t) => t.id !== a.id) };
    }
    case 'moveTier': {
      const i = doc.tiers.findIndex((t) => t.id === a.id);
      const j = i + a.delta;
      if (i < 0 || j < 0 || j >= doc.tiers.length) return doc;
      const tiers = [...doc.tiers];
      [tiers[i], tiers[j]] = [tiers[j], tiers[i]];
      return { ...doc, tiers };
    }
    case 'settings':
      return { ...doc, settings: { ...doc.settings, ...a.patch } };
  }
}

export function listReducer(doc: TierListDoc | null, a: Action): TierListDoc | null {
  if (a.type === 'load') return a.doc;
  if (!doc) return doc;
  const next = reduce(doc, a);
  return next === doc ? doc : { ...next, updatedAt: Date.now() };
}

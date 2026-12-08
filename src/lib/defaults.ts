import type { DisplaySettings, TierListDoc } from '../types';
import { uid } from './ids';

export const PRESET_COLORS = [
  '#ff7f7f', '#ffbf7f', '#ffdf7f', '#ffff7f', '#bfff7f', '#7fff7f',
  '#7fffff', '#7fbfff', '#bf7fff', '#ff7fdf', '#c8c8c8', '#5c5c66',
];

const DEFAULT_TIERS: [string, string][] = [
  ['Favorites – Will Reread', '#ff7f7f'],
  ['Favorites', '#ffbf7f'],
  ['Great', '#ffdf7f'],
  ['Liked It', '#ffff7f'],
  ['Okay', '#bfff7f'],
  ['Bad', '#7fbfff'],
  ['Dropped It', '#bf7fff'],
];

export const DEFAULT_SETTINGS: DisplaySettings = {
  aspect: 'book',
  fit: 'cover',
  gap: 4,
  size: 104,
  showTitles: false,
  tierFont: 13,
};

export function newList(title = 'My Book Tier List', category = 'books'): TierListDoc {
  const now = Date.now();
  return {
    id: uid('l_'),
    version: 1,
    title,
    category,
    tiers: DEFAULT_TIERS.map(([name, color]) => ({ id: uid('t_'), name, color, itemIds: [] })),
    items: {},
    settings: { ...DEFAULT_SETTINGS },
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Bring stored/imported lists up to date. Lists from before the Unranked pool
 * was removed get their pool items appended to the top tier.
 */
export function migrateDoc(doc: TierListDoc): TierListDoc {
  const legacy = doc as TierListDoc & { pool?: string[] };
  const { pool = [], ...stored } = legacy;
  // Settings added later (e.g. tierFont) get their defaults.
  const rest = { ...stored, settings: { ...DEFAULT_SETTINGS, ...stored.settings } };
  if (!pool.length) return rest;
  const tiers = rest.tiers.length ? rest.tiers : [{ id: uid('t_'), name: 'New tier', color: PRESET_COLORS[0], itemIds: [] }];
  return { ...rest, tiers: tiers.map((t, i) => (i === 0 ? { ...t, itemIds: [...t.itemIds, ...pool] } : t)) };
}

/** Readable text colour (dark/light) for a background hex colour. */
export function textOn(hex: string): string {
  const m = hex.replace('#', '').match(/.{2}/g);
  if (!m) return '#111';
  const [r, g, b] = m.map((x) => parseInt(x, 16) / 255);
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.5 ? '#111' : '#f5f5f5';
}

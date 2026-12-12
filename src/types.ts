export type AspectMode = 'book' | 'square' | 'original';
export type FitMode = 'cover' | 'contain' | 'fill';

export interface DisplaySettings {
  aspect: AspectMode;
  fit: FitMode;
  /** Gap between items in px (0 = covers flush against each other). */
  gap: number;
  /** Slot height in px. */
  size: number;
  showTitles: boolean;
  /** Font size of tier names in px. */
  tierFont: number;
}

export interface Item {
  id: string;
  title: string;
  subtitle?: string;
  /** Key of the image blob in the images store. */
  imageId: string;
  /** Where the item came from, used for "other covers". */
  source?: {
    provider: string;
    /** The search result's id (e.g. the book's work), to tell it is already on the list. */
    id?: string;
    altRef?: string;
    url?: string;
  };
}

export interface Tier {
  id: string;
  name: string;
  color: string;
  itemIds: string[];
}

export interface TierListDoc {
  id: string;
  version: 1;
  title: string;
  /** Provider id used for search (books, later movies/games...). */
  category: string;
  tiers: Tier[];
  /** Uploaded items not placed in a tier yet (shown in the sidebar's Upload view). */
  pool?: string[];
  items: Record<string, Item>;
  settings: DisplaySettings;
  createdAt: number;
  updatedAt: number;
}

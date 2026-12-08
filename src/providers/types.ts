// Types for search providers (one per category) and their results.

/** One entry in a search result list (e.g. one book/work). */
export interface SearchResult {
  /** Stable id within this provider (e.g. Open Library work key). */
  id: string;
  title: string;
  /** Secondary line: author for books, year/director for movies, etc. */
  subtitle?: string;
  year?: number;
  /** Best cover/poster URL (absolute; its host must allow cross-origin requests). */
  image: string;
  /** Smaller version of `image` for result grids (falls back to `image`). */
  thumb?: string;
  /** Opaque token passed back to `alternatives()` to fetch other covers. */
  altRef?: string;
}

/** One page of search results. Long lists (genres, authors) are paged. */
export interface SearchPage {
  results: SearchResult[];
  hasMore: boolean;
  /** What kind of search the query was understood as. */
  kind: 'title' | 'author' | 'genre';
  /** Heading for author/genre lists, e.g. "Books by J.R.R. Tolkien". */
  label?: string;
  /**
   * The same results once slower cover checks are done (better covers; results
   * whose cover turned out blank are left out). Absent when nothing is pending.
   */
  refined?: Promise<SearchResult[]>;
}

/** An alternative cover/image for a result. */
export interface CoverOption {
  image: string;
  /** Smaller version of `image` for previews (falls back to `image`). */
  thumb?: string;
  /** Where the cover is from, e.g. "Apple Books" or "Del Rey · 2005". */
  label?: string;
  width?: number;
  height?: number;
}

/** Items related to one item, e.g. "The Stormlight Archive" or "More by Brandon Sanderson". */
export interface RelatedGroup {
  label: string;
  results: SearchResult[];
}

export interface ProviderInfo {
  id: string;
  label: string;
  /** Default aspect ratio of slots for this category, e.g. 2/3 for books. */
  defaultAspect: 'book' | 'square' | 'original';
  searchPlaceholder: string;
  /** Genres the sidebar's genre picker offers (see Provider.browse). */
  genres?: Genre[];
}

export interface Genre {
  id: string;
  label: string;
  /** Heading the genre is listed under, e.g. "Fiction". */
  group?: string;
}

/**
 * A search provider for one category (books, movies, games, ...).
 * Adding a category = implementing this interface and registering it in
 * providers/index.ts. Providers run in the browser, so every source they
 * call must allow cross-origin requests (CORS) and need no secret key.
 */
export interface Provider {
  info: ProviderInfo;
  /** `page` is 0-based; long result lists are returned in pages. */
  search(query: string, page: number): Promise<SearchPage>;
  /**
   * Instant results from data bundled with the site (no network once loaded),
   * shown while `search` runs; null when there is nothing local to show.
   */
  quick?(query: string): Promise<SearchPage | null>;
  /** Most popular items in one of `info.genres` (or overall for genreId ''), paged like `search`. */
  browse?(genreId: string, page: number): Promise<SearchPage>;
  /** Other covers/images for a result, given its `altRef`. */
  alternatives?(altRef: string): Promise<CoverOption[]>;
  /** A few items related to a result (same series, same author…), given its `altRef`. */
  related?(altRef: string): Promise<RelatedGroup[]>;
}

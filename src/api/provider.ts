// Client side of the provider interface. The UI only depends on this; each
// category (books, movies, ...) is implemented under src/providers and runs in
// the browser, calling its sources directly.
import type { CoverOption, Genre, ProviderInfo, RelatedGroup, SearchPage, SearchResult } from '../providers/types';
import { providers as registry } from '../providers';

export type { CoverOption, Genre, ProviderInfo, RelatedGroup, SearchPage, SearchResult };

export const providers: ProviderInfo[] = Object.values(registry).map((p) => p.info);

export interface ProviderClient {
  id: string;
  /** `page` is 0-based; check `hasMore` and request the next page while scrolling. */
  search(query: string, page: number, signal?: AbortSignal): Promise<SearchPage>;
  /** Instant local results while `search` runs (null if none). */
  quick(query: string): Promise<SearchPage | null>;
  /** Most popular items in a genre (from ProviderInfo.genres, or overall for ''), paged like search. */
  browse(genreId: string, page: number, signal?: AbortSignal): Promise<SearchPage>;
  alternatives(altRef: string, signal?: AbortSignal): Promise<CoverOption[]>;
  /** A few items related to a result (same series, same author…). */
  related(altRef: string, signal?: AbortSignal): Promise<RelatedGroup[]>;
}

/** Rejects when `signal` aborts (the work itself finishes and is cached for next time). */
function abortable<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  if (signal.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

export function providerClient(id: string): ProviderClient {
  const p = registry[id] ?? registry.books;
  return {
    id,
    search: (q, page, signal) => abortable(p.search(q.slice(0, 200), page), signal),
    quick: (q) => (p.quick ? p.quick(q.slice(0, 200)) : Promise.resolve(null)),
    browse: (genre, page, signal) =>
      abortable(p.browse ? p.browse(genre, page) : Promise.resolve({ results: [], hasMore: false, kind: 'genre' as const }), signal),
    alternatives: (ref, signal) => abortable(p.alternatives ? p.alternatives(ref) : Promise.resolve([]), signal),
    related: (ref, signal) => abortable(p.related ? p.related(ref) : Promise.resolve([]), signal),
  };
}

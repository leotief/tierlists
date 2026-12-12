import { useDraggable, useDroppable } from '@dnd-kit/core';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Genre, ProviderClient, RelatedGroup, SearchPage, SearchResult } from '../api/provider';
import type { TierListDoc } from '../types';
import { Popover } from './Popover';
import { UploadPanel } from './UploadPanel';

export interface ResultDragData {
  type: 'result';
  result: SearchResult;
  /** The cover as the sidebar shows it (its pixels are copied into the list, no reload). */
  img: () => HTMLImageElement | null;
}

interface Props {
  provider: ProviderClient;
  /** The open list; its upload pool is shown in the Upload view. */
  doc: TierListDoc;
  placeholder: string;
  genres: Genre[];
  draggingItem: boolean;
  isAdded: (r: SearchResult) => boolean;
  onFiles: (files: File[]) => void;
  /** An uploaded image is being dragged from a tier (dropping it on the sidebar returns it to the uploads). */
  draggingUpload: boolean;
  onDelete: (id: string) => void;
}

function ResultCard({ result, added, onOpen, bare }: { result: SearchResult; added: boolean; onOpen?: () => void; bare?: boolean }) {
  const img = useRef<HTMLImageElement>(null);
  // Unique per card and stable when a better cover replaces the result's image.
  const dragId = `r:${useId()}`;
  const { setNodeRef, listeners, attributes, isDragging } = useDraggable({
    id: dragId,
    data: { type: 'result', result, img: () => img.current } satisfies ResultDragData,
  });
  const [loaded, setLoaded] = useState(false);
  const [broken, setBroken] = useState(false);
  if (broken) return null;
  return (
    <div className={`result ${isDragging ? 'dragging' : ''} ${added ? 'added' : ''}`}>
      <div
        ref={setNodeRef}
        className="result-cover"
        title={onOpen ? `${result.title}\nClick for details, drag onto a tier to add` : undefined}
        onClick={onOpen}
        {...listeners}
        {...attributes}
      >
        <img
          ref={img}
          src={result.thumb ?? result.image}
          alt=""
          crossOrigin="anonymous"
          draggable={false}
          loading="lazy"
          className={loaded ? 'loaded' : ''}
          onError={() => setBroken(true)}
          onLoad={(e) => (e.currentTarget.naturalWidth < 40 ? setBroken(true) : setLoaded(true))}
        />
        {added && <span className="badge">✓</span>}
      </div>
      {!bare && (
        <div className="result-meta">
          <div className="result-title">{result.title}</div>
        </div>
      )}
    </div>
  );
}

/** A book's page in the sidebar: its cover, full title and author, then related books. */
function Detail({
  result,
  provider,
  isAdded,
  onOpen,
  onBack,
}: {
  result: SearchResult;
  provider: ProviderClient;
  isAdded: (r: SearchResult) => boolean;
  onOpen: (r: SearchResult) => void;
  onBack: () => void;
}) {
  const [groups, setGroups] = useState<RelatedGroup[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    setGroups(null);
    setError('');
    if (!result.altRef) return setGroups([]);
    const ctrl = new AbortController();
    provider
      .related(result.altRef, ctrl.signal)
      .then(setGroups)
      .catch((e) => !ctrl.signal.aborted && setError(String((e as Error).message ?? e)));
    return () => ctrl.abort();
  }, [result, provider]);

  return (
    <div className="detail">
      <button type="button" className="detail-back" onClick={onBack}>
        ← Back
      </button>
      <div className="detail-head">
        <div className="detail-cover">
          <ResultCard result={result} added={isAdded(result)} bare />
        </div>
        <div className="detail-info">
          <div className="detail-title">{result.title}</div>
          {result.subtitle && <div className="detail-author">{result.subtitle}</div>}
          {result.year && <div className="detail-year">{result.year}</div>}
        </div>
      </div>
      <hr className="detail-rule" />
      {!groups && !error && <div className="status">Loading related books…</div>}
      {error && <div className="status error">{error}</div>}
      {groups && !groups.length && <div className="status">No related books found.</div>}
      {groups?.map((g) => (
        <div key={g.label} className="detail-group">
          {g.label && <div className="list-label">{g.label}</div>}
          <div className="results">
            {g.results.map((r) => (
              <ResultCard key={r.id + r.image} result={r} added={isAdded(r)} onOpen={() => onOpen(r)} />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

const fold = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** Results whose title/author contain every word of the query. */
function filterLoaded(results: SearchResult[], q: string): SearchResult[] {
  const words = fold(q).split(' ').filter(Boolean);
  return results.filter((r) => {
    const hay = ' ' + fold(`${r.title} ${r.subtitle ?? ''}`) + ' ';
    return words.every((w) => hay.includes(' ' + w));
  });
}

/**
 * Apply a page's `refined` results (better covers) to a list that contains
 * that page: its results are replaced, the ones left out are removed.
 */
const applyRefined = (list: SearchResult[], before: SearchResult[], after: SearchResult[]) => {
  const page = new Set(before.map((r) => r.id));
  const byId = new Map(after.map((r) => [r.id, r]));
  return list.flatMap((r) => (!page.has(r.id) ? [r] : byId.has(r.id) ? [byId.get(r.id)!] : []));
};

const sameKey = (r: SearchResult) => `${r.title.toLowerCase()}|${r.subtitle ?? ''}`;

const dedupe = (prev: SearchResult[], next: SearchResult[]) => {
  const seen = new Set([...prev.map(sameKey), ...prev.map((r) => r.id)]);
  return [...prev, ...next.filter((r) => !seen.has(sameKey(r)) && !seen.has(r.id))];
};

/**
 * `next`, with the results of `prev` it lacks put back where they were, so
 * what is on screen doesn't jump away or vanish when the next search for the
 * same text arrives (e.g. the full search, which doesn't match a half-typed word).
 */
function keepPlaces(prev: SearchResult[], next: SearchResult[]): SearchResult[] {
  const ids = new Set(next.map((r) => r.id));
  const keys = new Set(next.map(sameKey));
  const out = [...next];
  prev.forEach((r, i) => {
    if (ids.has(r.id) || keys.has(sameKey(r))) return;
    ids.add(r.id);
    keys.add(sameKey(r));
    out.splice(Math.min(i, out.length), 0, r);
  });
  return out;
}

interface GenreList {
  id: string;
  results: SearchResult[];
  page: number;
  hasMore: boolean;
}

export function Sidebar({ provider, doc, placeholder, genres, draggingItem, draggingUpload, isAdded, onFiles, onDelete }: Props) {
  const pool = doc.pool ?? [];
  const [upload, setUpload] = useState(false);
  const [genre, setGenre] = useState('');
  const [genreMenu, setGenreMenu] = useState(false);
  const [gList, setGList] = useState<GenreList | null>(null);
  const [gLoading, setGLoading] = useState(false);
  const gAbort = useRef<AbortController | null>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [label, setLabel] = useState<string | undefined>();
  const [page, setPage] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  /** The query the search results are for. */
  const [resultsQ, setResultsQ] = useState('');
  /** Instant results from the provider's local data, for `q`. */
  const [instant, setInstant] = useState<{ q: string; page: SearchPage } | null>(null);
  const [fileOver, setFileOver] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const lastQuery = useRef('');
  const bodyRef = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  /** Opened books (a book's page; Back goes to the previous one, then to the list). */
  const [stack, setStack] = useState<SearchResult[]>([]);
  const detail = stack[stack.length - 1];
  const listScroll = useRef(0);
  const openBook = (r: SearchResult) => {
    if (!stack.length) listScroll.current = bodyRef.current?.scrollTop ?? 0;
    setStack((s) => [...s, r]);
  };
  // A book's page starts at the top; back on the list, it is where it was.
  useLayoutEffect(() => {
    bodyRef.current?.scrollTo(0, stack.length ? 0 : listScroll.current);
  }, [stack]);
  // A new search or genre leaves the book's page.
  useEffect(() => {
    listScroll.current = 0;
    setStack([]);
  }, [query, genre]);

  const q = query.trim();
  const genreLabel = genres.find((g) => g.id === genre)?.label ?? '';
  const loaded = gList && gList.id === genre ? gList : null;
  const local = useMemo(() => (genre && q && loaded ? filterLoaded(loaded.results, q) : null), [genre, q, loaded]);
  /** What the list shows: a genre's (or overall) most popular books, or a search. */
  const view = !q ? 'genre' : 'search';
  /** Search results for what is typed now. */
  const live = !loading && resultsQ === q ? results : null;
  const quickPage = instant?.q === q ? instant.page : null;
  /** What the search list showed last; results that still match stay where they are. */
  const prevShown = useRef<SearchResult[]>([]);
  /**
   * The search list: the full search's results, with the instant local ones
   * it lacks and those already on screen that still match the text kept in
   * their places. Matches among the loaded genre books come first.
   */
  const shown = useMemo(() => {
    if (!q) return [];
    const quickResults = quickPage?.results ?? [];
    let list = keepPlaces(quickResults, live ?? []);
    list = keepPlaces(filterLoaded(prevShown.current, q), list);
    return local?.length ? dedupe(local, list) : list;
  }, [q, live, quickPage, local]);
  useEffect(() => {
    prevShown.current = shown;
  }, [shown]);
  const shownLabel = live ? label : quickPage?.label;
  /** A search for what is typed is still to come (waiting for the pause after typing, or running). */
  const searching = loading || (q.length >= 3 && resultsQ !== q);

  const { setNodeRef: trashRef, isOver: overTrash } = useDroppable({
    id: 'trash',
    disabled: !draggingItem,
    data: { type: 'trash' },
  });

  const run = async (q: string) => {
    q = q.trim();
    if (!q || q === lastQuery.current) return;
    lastQuery.current = q;
    abort.current?.abort();
    const ctrl = (abort.current = new AbortController());
    setLoading(true);
    setError('');
    try {
      const res = await provider.search(q, 0, ctrl.signal);
      setResults(res.results);
      setResultsQ(q);
      setLabel(res.label);
      setHasMore(res.hasMore);
      setPage(0);
      res.refined?.then((after) => !ctrl.signal.aborted && setResults((prev) => prev && applyRefined(prev, res.results, after))).catch(() => {});
    } catch (e) {
      if (!ctrl.signal.aborted) {
        setError(String((e as Error).message ?? e));
        setResults(null);
        setResultsQ(q);
      }
    } finally {
      if (!ctrl.signal.aborted) setLoading(false);
    }
  };

  // Search as you type: instant local results on every keystroke, the full
  // search after a short pause (Enter searches immediately).
  // Emptying the field clears the results.
  useEffect(() => {
    const typed = query.trim();
    if (!typed) {
      abort.current?.abort();
      lastQuery.current = '';
      setResults(null);
      setResultsQ('');
      setInstant(null);
      setHasMore(false);
      setLabel(undefined);
      setLoading(false);
      setError('');
      return;
    }
    // Each change of the text starts at the top of the list (arriving results don't move it).
    if (!stack.length) bodyRef.current?.scrollTo(0, 0);
    let alive = true;
    provider
      .quick(typed)
      .then((page) => alive && page && setInstant({ q: typed, page }))
      .catch(() => {});
    if (typed.length < 3) return () => void (alive = false);
    const t = setTimeout(() => run(query), 350);
    return () => {
      alive = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  // The most popular books overall, or of the picked genre, show while the
  // search box is empty (kept while you type, so clearing the search box
  // brings the list back without reloading it).
  useEffect(() => {
    gAbort.current?.abort();
    if (gList?.id === genre) return;
    const ctrl = (gAbort.current = new AbortController());
    setGList(null);
    setGLoading(true);
    setError('');
    provider
      .browse(genre, 0, ctrl.signal)
      .then((res) => {
        setGList({
          id: genre,
          results: res.results,
          page: 0,
          hasMore: res.hasMore,
        });
        bodyRef.current?.scrollTo(0, 0);
        res.refined
          ?.then((after) => !ctrl.signal.aborted && setGList((g) => (g && g.id === genre ? { ...g, results: applyRefined(g.results, res.results, after) } : g)))
          .catch(() => {});
      })
      .catch((e) => !ctrl.signal.aborted && setError(String((e as Error).message ?? e)))
      .finally(() => !ctrl.signal.aborted && setGLoading(false));
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [genre, provider]);

  // Long lists (genres, authors) load the next page when the end of the list
  // scrolls into view.
  const loadMore = async () => {
    if (view !== 'search') return loadMoreGenre();
    const q = lastQuery.current;
    if (!q || loadingMore || !hasMore) return;
    setLoadingMore(true);
    const ctrl = abort.current;
    try {
      const res = await provider.search(q, page + 1, ctrl?.signal);
      if (q !== lastQuery.current) return;
      setResults((prev) => dedupe(prev ?? [], res.results));
      res.refined?.then((after) => q === lastQuery.current && setResults((prev) => prev && applyRefined(prev, res.results, after))).catch(() => {});
      setHasMore(res.hasMore);
      setPage(page + 1);
    } catch {
      /* aborted or failed; scrolling again retries */
    } finally {
      setLoadingMore(false);
    }
  };

  const loadMoreGenre = async () => {
    if (!loaded || loadingMore || !loaded.hasMore) return;
    setLoadingMore(true);
    try {
      const res = await provider.browse(loaded.id, loaded.page + 1, gAbort.current?.signal);
      res.refined
        ?.then((after) => setGList((g) => (g && g.id === loaded.id ? { ...g, results: applyRefined(g.results, res.results, after) } : g)))
        .catch(() => {});
      setGList((g) =>
        g && g.id === loaded.id
          ? {
              ...g,
              results: dedupe(g.results, res.results),
              page: g.page + 1,
              hasMore: res.hasMore,
            }
          : g,
      );
    } catch {
      /* aborted or failed; scrolling again retries */
    } finally {
      setLoadingMore(false);
    }
  };

  const more = view === 'search' ? !!live && hasMore : view === 'genre' && !!loaded?.hasMore;
  const busy = view === 'search' ? loading : view === 'genre' && gLoading;

  useEffect(() => {
    const el = sentinel.current;
    if (!el || !more || busy) return;
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && loadMore(), {
      root: bodyRef.current,
      rootMargin: '0px 0px 600px 0px',
    });
    io.observe(el);
    return () => io.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [more, busy, page, loadingMore, results, loaded]);

  const clearGenre = (
    <button className="genre-x" title="All genres" aria-label={`Clear genre ${genreLabel}`} onClick={() => setGenre('')}>
      <svg viewBox="0 0 10 10" width="7" height="7" aria-hidden="true">
        <path d="M1 1 9 9M9 1 1 9" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    </button>
  );

  const renderResults = (list: SearchResult[] | undefined) => (
    <div className="results">
      {list?.map((r) => (
        <ResultCard key={r.id} result={r} added={isAdded(r)} onOpen={() => openBook(r)} />
      ))}
    </div>
  );

  const hasFiles = (e: React.DragEvent) => Array.from(e.dataTransfer.types).includes('Files');

  return (
    <aside
      ref={trashRef}
      className={`sidebar ${fileOver ? 'file-over' : ''}`}
      onDragOver={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        setFileOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setFileOver(false);
      }}
      onDrop={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        setFileOver(false);
        onFiles(Array.from(e.dataTransfer.files).filter((f) => f.type.startsWith('image/')));
        setUpload(true);
      }}
    >
      <nav className="side-tabs">
        <button className={upload ? '' : 'active'} onClick={() => setUpload(false)}>
          Search
        </button>
        <button className={upload ? 'active' : ''} onClick={() => setUpload(true)}>
          Upload{pool.length ? ` (${pool.length})` : ''}
        </button>
      </nav>

      {upload ? (
        <UploadPanel doc={doc} onFiles={onFiles} onDelete={onDelete} />
      ) : (
        <>
          <form
            className="search"
            onSubmit={(e) => {
              e.preventDefault();
              lastQuery.current = '';
              run(query);
            }}
          >
            <div className="searchbar">
              {genres.length > 0 && (
                <button
                  type="button"
                  className={`genre-btn ${genre ? 'active' : ''} ${genreMenu ? 'open' : ''}`}
                  title={genre ? `Genre: ${genreLabel}` : 'Browse a genre'}
                  aria-label={genre ? `Genre: ${genreLabel}` : 'Browse a genre'}
                  onClick={() => setGenreMenu((o) => !o)}
                >
                  <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
                    <rect x="1.5" y="1.5" width="5" height="5" rx="1.2" />
                    <rect x="9.5" y="1.5" width="5" height="5" rx="1.2" />
                    <rect x="1.5" y="9.5" width="5" height="5" rx="1.2" />
                    <rect x="9.5" y="9.5" width="5" height="5" rx="1.2" />
                  </svg>
                </button>
              )}
              <input ref={searchInput} type="search" value={query} placeholder={placeholder} onChange={(e) => setQuery(e.target.value)} autoFocus />
              {query && (
                <button
                  type="button"
                  className="search-clear"
                  title="Clear search"
                  aria-label="Clear search"
                  onClick={() => {
                    setQuery('');
                    searchInput.current?.focus();
                  }}
                >
                  <svg viewBox="0 0 10 10" width="8" height="8" aria-hidden="true">
                    <path d="M1 1 9 9M9 1 1 9" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                  </svg>
                </button>
              )}
              <Popover open={genreMenu} onClose={() => setGenreMenu(false)} className="genre-menu">
                <div className="genre-list">
                  <button
                    type="button"
                    className={genre ? '' : 'active'}
                    onClick={() => {
                      setGenre('');
                      setGenreMenu(false);
                    }}
                  >
                    All genres
                  </button>
                </div>
                {[...new Set(genres.map((g) => g.group ?? ''))].map((group) => (
                  <div key={group} className="genre-group">
                    {group && <div className="pop-label">{group}</div>}
                    <div className="genre-list">
                      {genres
                        .filter((g) => (g.group ?? '') === group)
                        .map((g) => (
                          <button
                            type="button"
                            key={g.id}
                            className={g.id === genre ? 'active' : ''}
                            onClick={() => {
                              setGenre(g.id === genre ? '' : g.id);
                              setGenreMenu(false);
                            }}
                          >
                            {g.label}
                          </button>
                        ))}
                    </div>
                  </div>
                ))}
              </Popover>
            </div>
          </form>

          <div className="sidebar-body" ref={bodyRef}>
            {detail ? (
              <Detail key={detail.id + stack.length} result={detail} provider={provider} isAdded={isAdded} onOpen={openBook} onBack={() => setStack((s) => s.slice(0, -1))} />
            ) : (
            <>
                {view === 'genre' && (
                  <>
                    {gLoading && <div className="status">Loading {genre ? genreLabel : 'popular books'}…</div>}
                    {error && <div className="status error">{error}</div>}
                    {loaded && genre && (
                      <div className="list-label genre-label">
                        {genreLabel}
                        {clearGenre}
                      </div>
                    )}
                    {loaded && !loaded.results.length && <div className="status">No books found.</div>}
                    {renderResults(loaded?.results)}
                  </>
                )}
                {view === 'search' && (
                  <>
                    {searching && !shown.length && <div className="status">Searching…</div>}
                    {error && !searching && !shown.length && <div className="status error">{error}</div>}
                    {!searching && !error && !shown.length && q.length >= 3 && <div className="status">No results.</div>}
                    {shownLabel && !local?.length && !!shown.length && <div className="list-label">{shownLabel}</div>}
                    {!shown.length && !searching && !error && q.length < 3 && <div className="status hint">Search for a title or author, or pick a genre.</div>}
                    {renderResults(shown)}
                  </>
                )}
                {!busy && more && (
                  <div ref={sentinel} className="status">
                    {loadingMore ? 'Loading more…' : ''}
                  </div>
                )}
            </>
            )}
          </div>
        </>
      )}

      {draggingItem && <div className={`trash-overlay ${overTrash ? 'over' : ''}`}>{draggingUpload ? 'Drop here to move back to Upload' : 'Drop here to remove from list'}</div>}
      {fileOver && <div className="trash-overlay file">Drop images to add them</div>}
    </aside>
  );
}

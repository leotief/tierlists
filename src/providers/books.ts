// Book search. Runs in the browser: Open Library for everything, plus Apple
// Books (iTunes Search API) for covers. Both allow cross-origin requests.
//
// - Title search: Open Library search -> drop junk (box sets, summaries,
//   study guides, translations) -> one entry per book -> rank by relevance.
// - Author search ("tolkien"): every book by that author, most popular first.
// - Genre browse (picked in the sidebar): most-read books with that subject;
//   with no genre picked, the most-read books overall.
// - Cover: the cover Open Library's own search shows for the book, i.e. the
//   best-matching English edition's cover. The work's default cover is often a
//   dark scan of a library copy (barcode sticker blacked out), so it is only
//   a fallback. If that cover is itself a scan (its metadata points at
//   archive.org) or a movie/TV tie-in, the first clean, reasonably sharp
//   English edition cover is used instead. Search and genre lists always show
//   Open Library covers.
// - Languages: English books, plus books only published in German (German
//   title and cover). Books with English editions show in English, also when
//   searched by their German title ("Tintenherz", "Die Tribute von Panem").
// - Last resort: if Open Library finds nothing (or fails), one Apple Books
//   query in the German store; those results keep Apple's covers.
// - Other covers (at most 5): Apple Books' cover (one Apple query per click;
//   Apple allows ~20 requests per minute per visitor), the cover shown, then
//   the best other English edition covers.
// - Related books (a book's page in the sidebar): its series, if its editions
//   name one, then the author's most-read other books.

import type { CoverOption, Provider, RelatedGroup, SearchPage, SearchResult } from './types.ts';
import { CHECK_WIDTH, cleanPixels, coverFlaws, coverImageUrl, type CoverFlaws } from './coverCheck.ts';
import { authorKey, fetchJson, imageInfo, mapLimit, norm, timed, titleKey, tokens, TTLCache } from './util.ts';

const MAX_RESULTS = 16;
/** Author lists are sent to the browser in pages of this size. */
const PAGE_SIZE = 24;
const GENRE_PAGE = 40;
/** Covers offered under "Other covers", Apple's included. */
const MAX_ALTERNATIVES = 5;
/** How long a title search waits for a series lookup once Open Library has answered. */
const SERIES_WAIT = 1000;
/** How long `refined` waits for slow cover checks (slower ones finish in the background, cached). */
const REFINE_WAIT = 4000;

// ---------- title cleanup ----------

export const JUNK_TITLE =
  /\b(box(ed)? ?set|books? [ivx]+\s*[-–—]\s*[ivx]+|complete (series|collection|saga)|collection set|books? \d+\s*[-–—]\s*\d+|\d+ books? (collection|set)|colou?ring book|summary|study guide|supersummary|sparknotes|cliffsnotes|bookcaps|quicklet|shmoop|learning guide|trivia|analysis of|lessons inspired|workbook|amazing facts|reading guide|unofficial|unauthori[sz]ed|quiz book|conversations? on|conversation starters|book guide|photo guide|explains|life and legacy|bundle|cookbook|cocktail book|songbook|calendar|notebook|journal|sampler|excerpt|preview|book analysis|to be announced|untitled|shrink-?wrapped|\d+-book|desk diary|birthday book|audio collection|jigsaw book|lektürehilfe|lektüreschlüssel|zusammenfassung|erläuterungen|lernhilfe|unterrichtsmaterial(ien)?|textanalyse|interpretationshilfe)\b/i;
const JUNK_AUTHOR = /\b(summary|summaries|bookcaps|trivia|shmoop|supersummary|instant|quicklet|editors of|publishing|press)\b/i;
/** Omnibus / box sets: "The Mistborn Trilogy", "Six of Crows/Crooked Kingdom". */
export const OMNIBUS = /[a-z]\s?\/\s?[a-z]|\bbox\b|^(the )?[\w'’ ]+ (trilogy|series|saga|quartet|quintet|duology|omnibus|collection)$|\b(adventure|roleplaying|role-playing|board|card) game\b|\brpg\b/i;
/** Translated editions that slip through without accented letters. */
const FOREIGN_WORDS = /\b(edizione|edicion|edición|ausgabe|édition|speciale|especial|tome|tomo|volumen|livro|libro|roman|caixa|segunda|coleção|colección|edição|trilogia)\b/i;
/** Accented Latin letters or any non-Latin script (Greek, Cyrillic, CJK, …). */
const NON_ASCII_LETTER = /[À-ÖØ-öø-ÿĀ-ž]|[^\P{L}\p{Script=Latin}]/u;
const VARIANT_WORDS =
  /\b((disney\+?|netflix|hbo|movie|tv|film|media)\s+)?tie[- ]in( edition)?\b|\billustrated$|\b(illustrated|deluxe|special|collectors?|anniversary|\d+(st|nd|rd|th) anniversary|enhanced|annotated|exclusive|limited|signed|gift|hardcover|paperback|ebook|kindle) edition\b/gi;
const STOP = new Set(['the', 'a', 'an', 'of', 'and', 'by', 'in', 'on', 'to', 'book']);

/** Remove parentheticals, edition marketing words and split-volume suffixes. */
export function coreTitle(t: string): string {
  return t
    .replace(/\*+[^*]*\*+/g, '')
    .replace(/\s*[([][^)\]]*[)\]]/g, '')
    .replace(/[\s,:–—-]+part (one|two|three|four|five|\d+)$/i, '')
    .replace(/\.\s*\d\/[\d?]$/, '')
    .replace(VARIANT_WORDS, '')
    .replace(/\s+[-–—]\s*$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** Display title: core title without trailing noise like ": A Novel". */
export function displayTitle(t: string): string {
  return coreTitle(t).replace(/:\s*a novel$/i, '').replace(/[\s:,]+$/, '');
}

export function foreignOk(title: string, q: string, german = false): boolean {
  // A work with German editions may carry its German original title ("Die Känguru-Chroniken"): umlauts and ß are fine there.
  if (NON_ASCII_LETTER.test(german ? title.replace(/[äöüÄÖÜß]/g, '') : title) && !NON_ASCII_LETTER.test(q)) return false;
  if (FOREIGN_WORDS.test(title) && !FOREIGN_WORDS.test(q)) return false;
  return true;
}

/** Author strings that are really titles/junk. */
export function bogusAuthor(name: string | undefined): boolean {
  if (!name || JUNK_AUTHOR.test(name)) return true;
  if (/[a-z]/i.test(name) && /[Ѐ-ӿ԰-֏]/.test(name)) return true; // homoglyph knock-offs
  return tokens(name).filter((t) => STOP.has(t)).length >= 2;
}

// ---------- Open Library ----------

interface OLDoc {
  key: string;
  title: string;
  author_name?: string[];
  author_key?: string[];
  cover_i?: number;
  edition_count?: number;
  language?: string[];
  first_publish_year?: number;
  readinglog_count?: number;
  /** The edition Open Library picks for this query (lang=en prefers English). */
  editions?: { docs?: EditionDoc[] };
}

interface EditionDoc {
  title?: string;
  subtitle?: string;
  edition_name?: string[];
  language?: string[];
  cover_i?: number;
}

/**
 * Books are listed if they are published in English, or only in German
 * (every language tag is German): those keep their German title and cover.
 * Books with English editions are shown in English, whatever language the query names them in.
 */
export const germanOnly = (langs: string[] | undefined) => !!langs?.length && langs.every((l) => l === 'ger');
/** The language a book is shown in, from its editions' tags: German if it is only published in German. */
export const bookLanguage = (eds: OLEdition[]): 'eng' | 'ger' =>
  germanOnly(eds.flatMap((e) => (e.languages ?? []).map((l) => l.key.replace('/languages/', '')))) ? 'ger' : 'eng';

const OL_FIELDS =
  'key,title,author_name,author_key,cover_i,edition_count,language,first_publish_year,readinglog_count,editions,editions.title,editions.subtitle,editions.edition_name,editions.language,editions.cover_i';

/** Movie/TV tie-in editions (actors on the cover). */
export const TIE_IN = /\btie[- ]?in\b|\bmovie\b|\bmotion picture\b|\bfilm\b|\btv series\b|\bnetflix\b|\bhbo\b/i;
export const isTieIn = (e: { title?: string; subtitle?: string; edition_name?: string | string[] }) =>
  TIE_IN.test([e.title, e.subtitle, [e.edition_name ?? []].flat().join(' ')].join(' '));
const olCover = (id: number, size: 'M' | 'L' = 'L') => `https://covers.openlibrary.org/b/id/${id}-${size}.jpg?default=false`;

/**
 * The cover openlibrary.org shows in its search results: the matched edition's
 * cover (if that edition is in the book's language or untagged), else the work's cover.
 */
function docCover(d: OLDoc): { id?: number; suspect: boolean; alt?: number } {
  const e = d.editions?.docs?.[0];
  const lang = germanOnly(d.language) ? 'ger' : 'eng';
  const eOk = e?.cover_i && e.cover_i > 0 && (!e.language?.length || e.language.includes(lang));
  const work = d.cover_i && d.cover_i > 0 ? d.cover_i : undefined;
  if (eOk) return { id: e.cover_i, suspect: isTieIn(e), alt: work !== e.cover_i ? work : undefined };
  return { id: work, suspect: true };
}

/** One book (an Open Library "work"); near-duplicate works are merged into one. */
interface Book {
  key: string;
  title: string;
  author: string;
  aKey: string;
  /** Open Library author id, e.g. "OL26320A". */
  authorId?: string;
  tKey: string;
  /**
   * Other titles the query may name it by: its original title (Open Library
   * lists "Inkheart" as "Tintenherz") and the matched translated edition's
   * ("Die Tribute von Panem" for The Hunger Games). Used for relevance only.
   */
  alt: string[];
  year?: number;
  work: string;
  coverId?: number;
  /** Tie-in or foreign/fallback cover: look for a clean edition when shown. */
  coverSuspect: boolean;
  /** The work's own cover, tried first if the shown one turns out to be a library scan. */
  altCover?: number;
  editionCount: number;
  readinglog: number;
  english: boolean;
  /** Only published in German (shown under its German title). */
  german: boolean;
  rank: number;
}

/** Loose title key: no stopwords, no plural "s" ("The Fellowship of the Rings"). */
export const fuzzyKey = (t: string) =>
  tokens(coreTitle(t))
    .filter((w) => !STOP.has(w))
    .map((w) => (w.length > 3 ? w.replace(/s$/, '') : w))
    .join(' ');

/**
 * Filter junk and turn search docs into books, one entry per book: works with
 * the same author and (fuzzily) the same title are merged, keeping the first
 * (most relevant) one's cover.
 */
function toBooks(docs: OLDoc[], q: string, author?: string): Book[] {
  const books: Book[] = [];
  const byKey = new Map<string, Book>();
  const derivativeAuthors = new Set(docs.map((d) => authorKey(d.author_name?.[0])).filter((a) => a.length >= 4));
  for (const raw of docs) {
    // A work in the bundled index is already vetted, under its English title ("O Alquimista" is The Alchemist),
    // and so is a German-only record titled like its original ("Corpus Delicti" is The Method).
    const known =
      bookIndex?.byWork.get(raw.key) ??
      (germanOnly(raw.language) ? bookIndex?.byOrig.get(`${fuzzyKey(raw.title)}|${authorKey(author ?? raw.author_name?.[0])}`) : undefined);
    const d = known ? { ...raw, title: known.title } : raw;
    const a = author ?? (known ? known.author : d.author_name?.[0]);
    if (!a || !d.title || bogusAuthor(a)) continue;
    // A book the index lists under its English title isn't German-only, whichever record this is.
    const german = germanOnly(d.language) && !known?.otk;
    if (!known) {
      if (JUNK_TITLE.test(d.title) || OMNIBUS.test(d.title) || d.title.includes(' / ')) continue;
      if (!german && !foreignOk(d.title, q, d.language?.includes('ger'))) continue;
      if (d.language?.length && !d.language.includes('eng') && !german) continue;
    }
    const ed = d.editions?.docs?.[0];
    const translated = ed?.title && ed.language?.length && !ed.language.includes('eng') ? ed.title : undefined;
    const alt = [known && raw.title, translated].filter((t): t is string => !!t && t !== d.title);
    // Derivatives that name another author ("… by Sarah J. Maas - Book 5").
    const by = norm(d.title).match(/\bby ([a-z0-9 ]+)/);
    if (by && tokens(by[1]).some((t) => t !== authorKey(a) && derivativeAuthors.has(t))) continue;

    const aKey = authorKey(a);
    const key = `${fuzzyKey(d.title)}|${aKey}`;
    const existing = byKey.get(key);
    if (existing) {
      existing.editionCount += d.edition_count ?? 0;
      existing.readinglog += d.readinglog_count ?? 0;
      // An English record's cover goes before a German-only record's (the book is then shown in English).
      if (!existing.coverId || (existing.german && !german && !indexed(existing.work, key)))
        ({ id: existing.coverId, suspect: existing.coverSuspect, alt: existing.altCover } = docCover(d));
      existing.english ||= !!d.language?.includes('eng');
      existing.german &&= german;
      existing.alt.push(...alt);
      continue;
    }
    const cover = docCover(d);
    const hit = indexed(d.key, key);
    const b: Book = {
      key,
      title: displayTitle(d.title),
      author: a,
      aKey,
      authorId: d.author_key?.[0],
      tKey: titleKey(coreTitle(d.title)),
      alt,
      year: d.first_publish_year,
      work: d.key,
      // A book in the bundled index gets the cover chosen there (already the best one).
      coverId: hit?.cover ?? cover.id,
      coverSuspect: hit ? false : cover.suspect,
      altCover: hit ? undefined : cover.alt,
      editionCount: d.edition_count ?? 0,
      readinglog: d.readinglog_count ?? 0,
      english: !!d.language?.includes('eng'),
      german,
      rank: books.length,
    };
    books.push(b);
    byKey.set(key, b);
  }
  return books;
}

/** An Open Library search request; also waits for the bundled index, which toBooks() uses for covers. */
async function olSearch(url: string, ms: number): Promise<{ docs: OLDoc[] }> {
  const [data] = await Promise.all([fetchJson<{ docs: OLDoc[] }>(url, ms), loadIndex()]);
  return data;
}

const within = <T, F>(p: Promise<T>, ms: number, fallback: F): Promise<T | F> =>
  Promise.race([p, new Promise<F>((resolve) => setTimeout(() => resolve(fallback), ms))]);

export interface AltRef {
  w?: string; // Open Library work key
  t: string;
  a?: string;
  c?: number; // Open Library cover shown in the results
  ap?: string; // Apple Books cover shown in the results
}
const encodeRef = (r: AltRef) => JSON.stringify(r);
/** Also reads refs saved by older versions (base64url JSON). */
const decodeRef = (s: string): AltRef =>
  JSON.parse(s.startsWith('{') ? s : new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))));

/**
 * What cleanPage() needs to know about results beyond their cover: kept with
 * cached results (also across reloads), so a cached list is cleaned the same way.
 */
interface Hints {
  /** Works whose shown cover is a tie-in or a fallback. */
  s: string[];
  /** Work -> its own cover, when that differs from the edition cover shown. */
  a: [string, number][];
  /** Works with few editions: their cover gets a quick check that it isn't blank. */
  r: string[];
}

/** Books -> results (books without a cover are left out). */
function toResults(books: Book[]): { results: SearchResult[]; hints: Hints } {
  const hints: Hints = { s: [], a: [], r: [] };
  const results = books
    .filter((b) => b.coverId)
    .map((b) => {
      if (b.coverSuspect) hints.s.push(b.work);
      if (b.altCover) hints.a.push([b.work, b.altCover]);
      if (b.editionCount < 20) hints.r.push(b.work);
      return resultOf(b.work, b.title, b.author, b.year, b.coverId!);
    });
  applyHints(hints);
  return { results, hints };
}

function applyHints(h: Hints) {
  for (const w of h.s) suspectCovers.add(w);
  for (const [w, c] of h.a) altCovers.set(w, c);
  for (const w of h.r) rareBooks.add(w);
}

/**
 * Start the cover lookups cleanPage() will make (all cached),
 * so they run while the rest of the search is still waiting on Open Library.
 */
function warmCovers(books: Book[]) {
  for (const b of books) {
    if (!b.coverId || isIndexCover(b.work, b.title, b.author, b.coverId)) continue;
    void coverMeta(b.coverId);
    if (b.editionCount < 20) void imageInfo(olCover(b.coverId, 'M'), 5000);
  }
}

const resultOf = (work: string, title: string, author: string, year: number | undefined, cover: number): SearchResult => ({
  id: work,
  title,
  subtitle: author,
  year,
  image: olCover(cover),
  thumb: olCover(cover, 'M'),
  altRef: encodeRef({ w: work, t: title, a: author, c: cover }),
});

// ---------- clean covers ----------

export interface OLEdition {
  title?: string;
  subtitle?: string;
  edition_name?: string;
  covers?: number[];
  languages?: { key: string }[];
  physical_format?: string;
  publish_date?: string;
  publishers?: string[];
  /** e.g. "The Stormlight Archive #1"; publisher lines ("Penguin Classics") too. */
  series?: string[];
  authors?: { key: string }[];
}

/**
 * At most 2 edition-list requests to openlibrary.org at a time: it rate-limits
 * (refuses connections) when a page of results fires them all at once.
 * `urgent` requests (someone clicked "Other covers") skip ahead of background ones.
 */
let editionSlots = 2;
const editionQueue: (() => void)[] = [];
async function limited<T>(fn: () => Promise<T>, urgent = false): Promise<T> {
  if (editionSlots > 0) editionSlots--;
  else await new Promise<void>((r) => (urgent ? editionQueue.unshift(r) : editionQueue.push(r)));
  try {
    return await fn();
  } finally {
    const next = editionQueue.shift();
    if (next) next();
    else editionSlots++;
  }
}

const editionsCache = new TTLCache<OLEdition[]>(1000 * 60 * 60 * 24);
const workEditions = (work: string, urgent = false) =>
  editionsCache.wrap(work, () =>
    limited(async () => (await fetchJson<{ entries?: OLEdition[] }>(`https://openlibrary.org${work}/editions.json?limit=500`, 10000)).entries ?? [], urgent),
  );

/** An edition in the book's language (see bookLanguage()): tagged so, or untagged with the book's own title. */
export const inLanguage = (e: OLEdition, tKey: string, lang: 'eng' | 'ger') => {
  const langs = (e.languages ?? []).map((l) => l.key);
  return langs.includes(`/languages/${lang}`) || (!langs.length && !!e.title && titleKey(coreTitle(e.title)).startsWith(tKey));
};
export const yearOf = (e: OLEdition) => Number(e.publish_date?.match(/\b(1[5-9]|20)\d\d\b/)?.[0]) || undefined;

/**
 * How suitable an edition's cover is as the default, lower is better:
 * tagged with the book's language (English, or German for German-only books), the book's own title (not "The Annotated Hobbit"), and not
 * published within a year of a movie/TV tie-in edition (unmarked tie-in
 * reprints cluster around the release, e.g. Eragon 2006).
 */
export function editionRanker(eds: OLEdition[], tKey: string) {
  const lang = `/languages/${bookLanguage(eds)}`;
  const tieYears = eds.filter((e) => !isClean(e) && isTieIn(e)).map(yearOf).filter((y): y is number => !!y);
  return (e: OLEdition) => {
    const y = yearOf(e);
    const nearTie = !!y && tieYears.some((t) => Math.abs(t - y) <= 1);
    const otherTitle = !!e.title && !titleKey(coreTitle(e.title)).startsWith(tKey);
    const tagged = (e.languages ?? []).some((l) => l.key === lang);
    return (otherTitle ? 4 : 0) + (nearTie ? 2 : 0) + (tagged ? 0 : 1);
  };
}

/** Not a movie/TV tie-in, not an audiobook (square covers). */
export const isClean = (e: OLEdition) => !isTieIn(e) && !/audio|\bcd\b|cassette/i.test(e.physical_format ?? '');

interface CoverMeta {
  /** Photo of a physical library copy scanned by the Internet Archive (dark, stickers, redacted barcodes). */
  scan: boolean;
  width: number;
  height: number;
}
const metaCache = new TTLCache<CoverMeta | null>(1000 * 60 * 60 * 24, 20000, 'cover-meta');
/** Open Library's record for an uploaded cover: where it came from and its full size. */
const coverMeta = (id: number) =>
  metaCache.wrap(String(id), async () => {
    const m = await fetchJson<{ source_url?: string | null; width?: number; height?: number }>(`https://covers.openlibrary.org/b/id/${id}.json`, 5000).catch(() => null);
    return m ? { scan: /archive\.org/.test(m.source_url ?? ''), width: m.width ?? 0, height: m.height ?? 0 } : null;
  });
/**
 * An image shaped like something other than a book cover: a page scanned or
 * rendered from a PDF (exactly A4 or US Letter, large: often a title page or
 * a page of text) or a phone screenshot (taller than 1:2).
 */
export const oddShape = (width: number, height: number) => {
  const r = width / height;
  return r < 0.5 || (width >= 1200 && (Math.abs(r - Math.SQRT1_2) < 0.006 || Math.abs(r - 8.5 / 11) < 0.006));
};
const portrait = (m: CoverMeta | null, minW: number) =>
  !!m && !m.scan && m.width >= minW && m.height > 0 && m.width / m.height <= 0.9 && !oddShape(m.width, m.height);
/** A shown cover worth replacing: a library scan, or (when its size is known) tiny or not portrait (spreads, box sets). */
const badShown = (m: CoverMeta | null) => !!m && (m.scan || (m.width > 0 && m.height > 0 && !portrait(m, 150)));

/** Works whose shown cover is a tie-in or a fallback. */
const suspectCovers = new Set<string>();
/** Work -> its own cover, when that differs from the edition cover shown. */
const altCovers = new Map<string, number>();
/** Works with few editions, whose cover may be blank. */
const rareBooks = new Set<string>();
const cleanCache = new TTLCache<number | null>(1000 * 60 * 60 * 24, 5000, 'clean-cover');

/** Best clean edition cover of a work in its language (see editionRanker): not a scan, not a tie-in, preferably ≥ 300px wide. */
function cleanCover(work: string, title: string): Promise<number | null> {
  return cleanCache.wrap(work, async () => {
    const tKey = titleKey(coreTitle(title));
    const eds = await workEditions(work);
    const rank = editionRanker(eds, tKey);
    const lang = bookLanguage(eds);
    const ids = [
      ...new Set(
        eds
          .filter((e) => isClean(e) && inLanguage(e, tKey, lang) && !(e.title && (JUNK_TITLE.test(e.title) || OMNIBUS.test(e.title))))
          .map((e) => ({ e, r: rank(e) }))
          .sort((a, b) => a.r - b.r)
          .map(({ e }) => e.covers?.find((c) => c > 0))
          .filter((c): c is number => !!c),
      ),
    ].slice(0, 12);
    const metas = await mapLimit(ids, 6, coverMeta);
    const i = metas.findIndex((m) => portrait(m, 300));
    const j = i >= 0 ? i : metas.findIndex((m) => portrait(m, 150));
    return j >= 0 ? ids[j] : null;
  });
}

const coverIdOf = (r: SearchResult) => Number(r.image.match(/\/b\/id\/(\d+)-/)?.[1]);

/**
 * Swap scanned, tiny, non-portrait and tie-in covers on one page of results
 * for clean ones, and leave out results whose cover is blank (only checked for
 * books with few editions). Covers from the bundled index are already the best
 * and aren't checked. A bad edition cover is first swapped for the work's own
 * cover if that one is clean (one cheap covers-host lookup); only otherwise
 * are the work's editions searched. The page has until `until`: with `until`
 * = now, only what is already cached applies. Slower lookups finish in the
 * background and are cached, so the next load shows the clean cover.
 */
async function cleanPage(results: SearchResult[], until: number): Promise<SearchResult[]> {
  const out = await mapLimit(results, 16, async (r): Promise<SearchResult | null> => {
    const shown = coverIdOf(r);
    if (!shown || isIndexCover(r.id, r.title, r.subtitle, shown)) return r;
    const fix = async (): Promise<number | 'blank' | null> => {
      if (rareBooks.has(r.id)) {
        const info = await imageInfo(olCover(shown, 'M'), 5000);
        if (!(info && info.width >= 60 && info.bytes > 1500)) return 'blank';
      }
      const tieIn = suspectCovers.has(r.id);
      if (!tieIn && !badShown(await coverMeta(shown))) return null;
      const alt = altCovers.get(r.id);
      if (!tieIn && alt && portrait(await coverMeta(alt), 150)) return alt;
      return cleanCover(r.id, r.title);
    };
    const id = await within(fix().catch(() => null), Math.max(0, until - Date.now()), null);
    if (id === 'blank') return null;
    return id ? { ...r, ...resultOf(r.id, r.title, r.subtitle ?? '', r.year, id) } : r;
  });
  return out.filter((r): r is SearchResult => !!r);
}

/**
 * One page of results to show now (with what is already known about their
 * covers) and, if covers are still being checked, `refined` with the outcome.
 */
async function showPage(results: SearchResult[]): Promise<{ results: SearchResult[]; refined?: Promise<SearchResult[]> }> {
  const pending = results.some((r) => !isIndexCover(r.id, r.title, r.subtitle, coverIdOf(r)));
  const refined = pending ? cleanPage(results, Date.now() + REFINE_WAIT) : undefined;
  return { results: await cleanPage(results, Date.now()), refined };
}

// ---------- bundled index ----------

/**
 * public/data/books.json, built by scripts/build-book-index.ts from Open
 * Library's data dumps: the most-read books (English, or only published in German), each with the best cover
 * chosen offline (see the script). Loaded on first use (~1 MB).
 */
export interface BookIndexFile {
  v: 1;
  /** Date of the dumps it was built from. */
  built: string;
  authors: string[];
  /**
   * [work id ("OL45883W"), title, author (index into `authors`), first year or 0, cover id, readers,
   * series name ('' if none), original title when the title shown is its English edition's ("Tintenherz")]
   */
  books: [string, string, number, number, number, number, string?, string?][];
}

interface IndexBook {
  work: string;
  title: string;
  author: string;
  aKey: string;
  year?: number;
  cover: number;
  readers: number;
  tk: string;
  tTok: string[];
  /** titleKey() and tokens of its original title, when that isn't the one shown ("tintenherz" for Inkheart). */
  otk?: string;
  oTok?: string[];
  /** fuzzyKey() of its original title. */
  ofk?: string;
  initials: string;
  /** titleKey() of its series' name ("witcher"), if it belongs to one. */
  sk?: string;
}

interface BookIndex {
  books: IndexBook[];
  byWork: Map<string, IndexBook>;
  /** fuzzyKey(title) + "|" + author key -> book (Open Library often has duplicate works). */
  byKey: Map<string, IndexBook>;
  /** The same for original titles: a German-only record "Corpus Delicti" is the book listed in English as "The Method". */
  byOrig: Map<string, IndexBook>;
  /** Author key -> books, most read first. */
  byAuthor: Map<string, IndexBook[]>;
}

let bookIndex: BookIndex | null = null;
let indexP: Promise<BookIndex | null> | null = null;

async function readIndexFile(): Promise<BookIndexFile> {
  if (typeof document !== 'undefined') return fetchJson<BookIndexFile>(new URL('data/books.json', document.baseURI).href, 20000);
  // Node (spot-check scripts): read the file from the repo.
  const fsModule = 'node:fs/promises';
  const { readFile } = await import(/* @vite-ignore */ fsModule);
  return JSON.parse(await readFile(new URL('../../public/data/books.json', import.meta.url), 'utf8'));
}

/** Loads the index once; null if it is missing (search then works as without it). */
function loadIndex(): Promise<BookIndex | null> {
  indexP ??= timed('index load', readIndexFile())
    .then((f) => {
      const books = f.books.map(([w, title, a, year, cover, readers, series, orig]): IndexBook => {
        const author = f.authors[a];
        const sk = series ? titleKey(series) : undefined;
        const o = orig ? { otk: titleKey(orig), oTok: tokens(orig), ofk: fuzzyKey(orig) } : {};
        return { work: `/works/${w}`, title, author, aKey: authorKey(author), year: year || undefined, cover, readers, tk: titleKey(title), tTok: tokens(title), ...o, initials: initials(title), sk };
      });
      const byWork = new Map(books.map((b) => [b.work, b]));
      const byKey = new Map<string, IndexBook>();
      const byAuthor = new Map<string, IndexBook[]>();
      const byOrig = new Map<string, IndexBook>();
      for (const b of books) {
        const k = `${fuzzyKey(b.title)}|${b.aKey}`;
        if (!byKey.has(k)) byKey.set(k, b);
        // Only Latin-script titles and names have a key (others normalise to nothing).
        const o = b.ofk && b.aKey && `${b.ofk}|${b.aKey}`;
        if (o && !byOrig.has(o)) byOrig.set(o, b);
        byAuthor.set(b.aKey, [...(byAuthor.get(b.aKey) ?? []), b]);
      }
      return (bookIndex = { books, byWork, byKey, byOrig, byAuthor });
    })
    .catch(() => null);
  return indexP;
}

/** The indexed book for an Open Library work, or for a near-duplicate work of the same book. */
function indexed(work: string, key: string): IndexBook | undefined {
  return bookIndex?.byWork.get(work) ?? bookIndex?.byKey.get(key);
}

/** Is `cover` the index's cover for this book (so no checks are needed)? */
function isIndexCover(work: string, title: string, author: string | undefined, cover: number): boolean {
  if (!bookIndex || !cover) return false;
  return indexed(work, `${fuzzyKey(title)}|${authorKey(author)}`)?.cover === cover;
}

const indexResult = (b: IndexBook) => resultOf(b.work, b.title, b.author, b.year, b.cover);

/**
 * Instant results from the index while Open Library's search runs, following
 * the same rules where the index allows. An author's last name ("tolkien")
 * lists their indexed books. Otherwise books whose title or series name is the
 * query (1.0), whose title contains it as a phrase (0.6) or has all its words
 * (0.3); the last word may still be half-typed, and an author's
 * name in the query adds 0.4. Weak matches only when there is nothing better;
 * most read first; a fan abbreviation ("acotar") matches titles by initials.
 */
async function quick(rawQ: string): Promise<SearchPage | null> {
  const q = rawQ.trim().replace(/\s+/g, ' ');
  const qTok = tokens(q);
  if (norm(q).length < 2) return null;
  const idx = await loadIndex();
  if (!idx) return null;

  const qKey = titleKey(q);
  // Author (as the live search decides it): every query word is in the name
  // and the last name is one of them; a famous book titled exactly as the query goes first.
  for (const t of qTok) {
    const group = idx.byAuthor.get(t);
    const match = group?.find((b) => qTok.every((x) => tokens(b.author).includes(x)));
    if (!group || !match) continue;
    const own = group.filter((b) => b.author === match.author);
    const total = own.reduce((n, b) => n + b.readers, 0);
    const famous = idx.books.filter((b) => b.aKey !== match.aKey && b.tk === qKey && b.readers >= 0.3 * total);
    return { results: [...famous, ...own].slice(0, PAGE_SIZE).map(indexResult), hasMore: false, kind: 'author', label: `Books by ${match.author}` };
  }
  const queryIsTitle = idx.books.some((b) => b.tk === qKey || b.otk === qKey);

  const last = qTok[qTok.length - 1];
  const has = (tTok: string[], t: string, isLast: boolean) => tTok.includes(t) || (isLast && tTok.some((w) => w.startsWith(t)));
  const scored: { b: IndexBook; rel: number; exact: boolean }[] = [];
  for (const b of idx.books) {
    const mentioned = !queryIsTitle && qTok.includes(b.aKey) && qTok.length > 1;
    const authorTok = mentioned ? tokens(b.author) : [];
    const titleTok = qTok.filter((t) => !authorTok.includes(t));
    if (!titleTok.length) continue;
    const phrase = titleKey(titleTok.join(' '));
    const content = titleTok.filter((t) => !STOP.has(t));
    // Its shown title or its original one ("tintenherz"), whichever matches better.
    const match = (tk: string, tTok: string[]) => {
      if (tk === phrase) return 1;
      if ((' ' + tk).includes(' ' + phrase)) return 0.6; // phrase, the last word possibly half-typed
      return content.length && content.every((t) => has(tTok, t, t === last)) ? 0.3 : 0;
    };
    let rel = Math.max(match(b.tk, b.tTok), b.otk ? match(b.otk, b.oTok!) : 0);
    const exact = rel === 1;
    // The exact name of a series ("the witcher", "stormlight archive") matches its books like their title would.
    const exactSeries = !exact && b.sk === phrase;
    if (exactSeries) rel = 1;
    if (!rel) continue;
    if (mentioned) rel += 0.4;
    scored.push({ b, rel, exact: exact || exactSeries });
  }
  let books = scored.some((s) => s.rel >= 0.6) ? scored.filter((s) => s.rel >= 0.6) : scored;
  // Same rule as the live search: a widely read exact match hides books hardly anyone reads.
  const famous = Math.max(0, ...books.filter((s) => s.exact).map((s) => s.b.readers));
  if (famous >= 50) {
    const famousAuthors = new Set(books.filter((s) => s.exact && s.b.readers * 50 >= famous).map((s) => s.b.aKey));
    books = books.filter((s) => (s.exact ? famousAuthors.has(s.b.aKey) || s.b.readers * 50 >= famous : s.b.readers * 10 >= famous));
  }
  let list = books.map((s) => s.b);
  const k = norm(q);
  if (!list.length && /^[a-z]{3,10}$/.test(k)) list = idx.books.filter((b) => b.initials === k);
  if (!list.length) return null;
  list.sort((a, b) => b.readers - a.readers);
  return { results: list.slice(0, MAX_RESULTS).map(indexResult), hasMore: false, kind: 'title' };
}

// ---------- title search ----------

/**
 * Which books match the query: exact title 1.0 > query phrase inside the title
 * 0.6 > all query words present 0.3; the author named in the query ("the blade
 * itself abercrombie") adds 0.4. A series name ("the first law") makes that
 * series' books exact matches; `series` is then one of them.
 */
function rankTitle(books: Book[], q: string): { ranked: Ranked; series?: Book; exact: Set<string> } {
  const qTok = tokens(q);
  const qKey = titleKey(q);
  // If the whole query is a book title, its words aren't an author name ("Fourth Wing" vs Natasha Wing).
  const queryIsTitle = books.some((b) => b.tKey === qKey || [b.title, ...b.alt].some((t) => titleKey(t) === qKey || titleKey(coreTitle(t)) === qKey));
  const scored = books.map((b) => {
    const authorTok = new Set(tokens(b.author));
    const authorMentioned = !queryIsTitle && qTok.includes(b.aKey);
    const qTitleTok = qTok.filter((t) => !(authorMentioned && authorTok.has(t)));
    const qPhrase = titleKey(qTitleTok.join(' '));
    const qContent = qTitleTok.filter((t) => !STOP.has(t));
    // The best match among the titles it goes by (the one shown, its original, the matched translation).
    const match = (t: string) => {
      const tk = titleKey(t);
      if (tk === qPhrase || titleKey(coreTitle(t)) === qPhrase) return 1;
      if ((' ' + tk + ' ').includes(' ' + qPhrase + ' ')) return 0.6;
      const tTok = new Set(tokens(t));
      return qContent.length && qContent.every((w) => tTok.has(w)) ? 0.3 : 0;
    };
    const best = qPhrase ? Math.max(b.tKey === qPhrase ? 1 : 0, ...[b.title, ...b.alt].map(match)) : 0;
    const exact = best === 1;
    let rel = qPhrase ? best : authorMentioned ? 0.8 : 0;
    const titleHit = rel > 0 || !qPhrase;
    if (authorMentioned) rel += 0.4;
    return { b, rel, titleHit, exact };
  });
  // Series name ("the first law", "stormlight archive"): Open Library also
  // matches series metadata, so books whose titles lack the query lead its
  // results. If one is in its top 3 and its author has another in the top 8,
  // those books count as exact matches.
  // A query that is the exact title of one of the lead author's books is that
  // book, not a series ("the return of the king" also matches The Lord of the Rings),
  // unless that "book" is a set named after the series (see seriesNamed()).
  const exact = new Set(scored.filter((s) => s.exact).map((s) => s.b.key));
  const lead = scored.slice(0, 3).find((s) => !s.titleHit);
  const leadHasTitle = !!lead && scored.some((s) => s.exact && s.b.aKey === lead.b.aKey && !seriesNamed(s.b, lead.b));
  const series = lead && !leadHasTitle ? scored.slice(0, 8).filter((s) => !s.titleHit && s.b.aKey === lead.b.aKey) : [];
  if (series.length >= 2) {
    for (const s of scored) {
      // Other books that merely contain the series name ("The First Law of Motion") only fill empty result sets.
      if (!series.includes(s) && s.rel > 0 && s.rel < 1 && s.b.aKey !== lead!.b.aKey) s.rel = 0.2;
    }
    for (const s of series) s.rel = 1;
  }
  return {
    ranked: scored.filter((s) => s.rel > 0).map(({ b, rel }) => ({ b, rel })),
    series: series.length >= 2 ? lead!.b : undefined,
    exact,
  };
}

type Ranked = { b: Book; rel: number }[];

/**
 * A record by the series' author titled like the series but with only a
 * handful of editions next to the series' lead book ("The Witcher", 2 editions,
 * vs The Last Wish, 35) is a box set or compilation, not a book of its own
 * (The Return of the King has as many editions as its siblings).
 */
const seriesNamed = (b: Book, lead: Book) => b.aKey === lead.aKey && b.editionCount * 5 < lead.editionCount;

async function titleSearch(q: string): Promise<{ ranked: Ranked; series?: Book; exact: Set<string>; books: Book[] }> {
  const url = 'https://openlibrary.org/search.json?' + new URLSearchParams({ q, limit: '40', lang: 'en', fields: OL_FIELDS });
  const data = await olSearch(url, 10000);
  const books = toBooks(data.docs, q);
  return { ...rankTitle(books, q), books };
}

export const initials = (t: string) => tokens(displayTitle(t)).map((w) => w[0]).join('');

/**
 * Fan abbreviations ("acotar", "acomaf", "tog"): Open Library finds books
 * *tagged* with them, usually by the right author. Look through those
 * authors' most-read books for a title whose initials spell the query.
 */
async function expandAcronym(q: string, books: Book[]): Promise<string | null> {
  const k = norm(q);
  if (!/^[a-z]{3,10}$/.test(k)) return null;
  const direct = books.find((b) => initials(b.title) === k);
  if (direct) return direct.title;
  const authors = [...new Map(books.filter((b) => b.authorId).map((b) => [b.authorId!, b])).values()].slice(0, 3);
  const lists = await Promise.all(authors.map((b) => topBooksBy(b.authorId!, b.author, 100).catch(() => [] as Book[])));
  return lists.flat().find((b) => initials(b.title) === k)?.title ?? null;
}

const authorBooksCache = new TTLCache<Book[]>(1000 * 60 * 60);

/** An author's most-read books (English or widely read). */
function topBooksBy(authorId: string, authorName: string, limit: number): Promise<Book[]> {
  return authorBooksCache.wrap(`${authorId}|${limit}`, () => fetchTopBooks(authorId, authorName, limit));
}

async function fetchTopBooks(authorId: string, authorName: string, limit: number): Promise<Book[]> {
  const url = 'https://openlibrary.org/search.json?' + new URLSearchParams({ author_key: authorId, limit: String(limit), sort: 'readinglog', lang: 'en', fields: OL_FIELDS });
  const data = await olSearch(url, 10000);
  // Many translated works have no language tag ("Media guerra"): keep known-English, German-only or actually-read ones.
  return toBooks(data.docs, '', authorName).filter((b) => b.english || b.german || b.readinglog >= 10);
}

const seriesCache = new TTLCache<Book[]>(1000 * 60 * 60);

/**
 * All books of a series named by `q`, written by `lead`'s author: the author's
 * books Open Library matches to the series name, plus the author's books named
 * in the series' box-set titles ("First Law Trilogy Boxed Set The Blade
 * Itself, Before They Are Hanged, Last Argument of Kings"), which catches
 * volumes whose records don't mention the series.
 */
function seriesBooks(q: string, lead: Book): Promise<Book[]> {
  return seriesCache.wrap(`${lead.aKey}|${norm(q)}`, async () => {
    const url = 'https://openlibrary.org/search.json?' + new URLSearchParams({ q, author: lead.author, limit: '40', lang: 'en', fields: OL_FIELDS });
    const [data, all] = await Promise.all([
      olSearch(url, 8000),
      lead.authorId ? topBooksBy(lead.authorId, lead.author, 100).catch(() => [] as Book[]) : ([] as Book[]),
    ]);
    const own = data.docs.filter((d) => d.title && authorKey(d.author_name?.[0]) === lead.aKey);
    const direct = toBooks(own, q, lead.author).filter((b) => b.english || b.german || b.readinglog >= 10);
    const sets = own
      .filter((d) => JUNK_TITLE.test(d.title) || OMNIBUS.test(d.title))
      .map((d) => ' ' + norm(d.title) + ' ')
      .join('|');
    const named = all.filter((b) => {
      const k = titleKey(b.title);
      return k.length >= 4 && sets.includes(' ' + k + ' ');
    });
    const seen = new Set<string>();
    return [...direct, ...named].filter((b) => !seen.has(b.key) && !!seen.add(b.key));
  });
}

/** Most-read first (Open Library reading-log count), then most editions, then Open Library's order. */
const byPopularity = (a: Book, b: Book) => b.readinglog - a.readinglog || b.editionCount - a.editionCount || a.rank - b.rank;

/**
 * The books matching the query, most popular first; nothing else by the same
 * authors. For a series name, the whole series (the lookup must finish by
 * `until`; if slower, the result is `partial` and the lookup finishes in the
 * background, cached for the next search). Weak matches (only all words
 * present) are shown only when nothing matches better.
 */
async function pickTitleResults(ranked: Ranked, series: Book | undefined, exact: Set<string>, q: string, until: number): Promise<{ books: Book[]; partial: boolean }> {
  const strong = ranked.filter((x) => x.rel >= 0.6).map((x) => x.b);
  let partial = false;
  if (series) {
    const got = await within(seriesBooks(q, series).catch(() => []), Math.max(0, until - Date.now()), null);
    partial = !got;
    const seen = new Set(strong.map((b) => b.key));
    const extra = (got ?? []).filter((b) => !seen.has(b.key));
    warmCovers(extra);
    strong.push(...extra);
  }
  let books = strong.length ? strong : ranked.map((x) => x.b);
  // A German-only record of a book its author is read far more widely for in
  // English (an English book of theirs in the results has 10× the readers) is
  // that book's German edition filed as a work of its own.
  const englishReaders = new Map<string, number>();
  for (const b of books) if (!b.german) englishReaders.set(b.aKey, Math.max(englishReaders.get(b.aKey) ?? 0, b.readinglog));
  books = books.filter((b) => !b.german || (englishReaders.get(b.aKey) ?? 0) < 10 * Math.max(b.readinglog, 1));
  // A widely read exact match ("The Return of the King") hides other authors'
  // books that hardly anyone reads (namesakes, photo guides, sermons: under 2%
  // of its readers) and, outside a series, books that only contain the title
  // unless they are widely read too ("Dune Messiah" stays for "dune"; a stray
  // "The Return of the King Being the Third Part…" record goes): under 10%.
  const famous = Math.max(0, ...books.filter((b) => exact.has(b.key)).map((b) => b.readinglog));
  if (famous >= 50) {
    const famousAuthors = new Set(books.filter((b) => exact.has(b.key) && b.readinglog * 50 >= famous).map((b) => b.aKey));
    books = books.filter((b) => {
      if (!series && !exact.has(b.key)) return b.readinglog * 10 >= famous;
      return famousAuthors.has(b.aKey) || b.readinglog * 50 >= famous;
    });
  }
  // In a series result, the series' books come first, led by a book titled
  // exactly as the query (but not a set named after the series), then by popularity.
  const first = (b: Book) => (series ? 2 * +(b.aKey === series.aKey) + +(exact.has(b.key) && !seriesNamed(b, series)) : 0);
  const order = (a: Book, b: Book) => first(b) - first(a) || byPopularity(a, b);
  return { books: books.sort(order).slice(0, MAX_RESULTS + 6), partial };
}

// ---------- author search ----------

interface OLAuthor {
  key: string;
  name: string;
  readinglog_count?: number;
}

const authorCache = new TTLCache<OLAuthor | null>(1000 * 60 * 60, 300, 'author', true);

/**
 * Is the query a popular author's last name (optionally with first name)?
 * "tolkien", "joe abercrombie" -> yes; "emma" (a first name) -> no.
 */
function detectAuthor(q: string): Promise<OLAuthor | null> {
  const qTok = tokens(q);
  if (!qTok.length || qTok.length > 4 || qTok.every((t) => t.length < 3)) return Promise.resolve(null);
  return authorCache.wrap(norm(q), async () => {
    const url = 'https://openlibrary.org/search/authors.json?' + new URLSearchParams({ q, limit: '10', fields: 'key,name,readinglog_count' });
    const data = await fetchJson<{ docs: OLAuthor[] }>(url, 6000);
    const best = data.docs
      .filter((a) => {
        const name = new Set(tokens(a.name));
        return qTok.every((t) => name.has(t)) && qTok.includes(authorKey(a.name));
      })
      .sort((a, b) => (b.readinglog_count ?? 0) - (a.readinglog_count ?? 0))[0];
    return best && (best.readinglog_count ?? 0) >= 200 ? best : null;
  });
}

/**
 * Every book by the author (most read first), then books with the author's
 * name in the title (biographies…). A famous book by someone else whose title
 * is exactly the query goes first.
 */
async function authorBooks(author: OLAuthor, q: string, ranked: { b: Book }[]): Promise<Book[]> {
  const books = await topBooksBy(author.key, author.name, 400);
  const aKey = authorKey(author.name);
  const others = ranked.map((x) => x.b).filter((b) => b.aKey !== aKey);
  const famous = others.filter((b) => titleKey(b.title) === titleKey(q) && b.readinglog >= 0.3 * (author.readinglog_count ?? 0));
  const about = others.filter((b) => !famous.includes(b) && tokens(b.title).includes(aKey));
  return [...famous, ...books, ...about];
}

// ---------- genres (browse) ----------

/**
 * Genres offered in the sidebar's genre picker -> Open Library subject. Broad
 * tags are noisy on Open Library, so stricter publisher categories are used
 * where they gave cleaner lists in testing.
 */
const GENRES: { label: string; subject: string; group: 'Fiction' | 'Nonfiction' }[] = [
  { label: 'Fantasy', subject: 'Fantasy fiction', group: 'Fiction' },
  { label: 'Epic fantasy', subject: 'Fiction, fantasy, epic', group: 'Fiction' },
  { label: 'Urban fantasy', subject: 'urban fantasy', group: 'Fiction' },
  { label: 'Romantasy', subject: 'Fiction, romance, fantasy', group: 'Fiction' },
  { label: 'Science fiction', subject: 'Fiction, science fiction, general', group: 'Fiction' },
  { label: 'Space opera', subject: 'Fiction, science fiction, space opera', group: 'Fiction' },
  { label: 'Dystopian', subject: 'Fiction, dystopian', group: 'Fiction' },
  { label: 'Romance', subject: 'Fiction, romance, general', group: 'Fiction' },
  { label: 'Contemporary romance', subject: 'contemporary romance', group: 'Fiction' },
  { label: 'Dark romance', subject: 'dark romance', group: 'Fiction' },
  { label: 'Thrillers', subject: 'Fiction, thrillers, general', group: 'Fiction' },
  { label: 'Suspense', subject: 'Fiction, thrillers, suspense', group: 'Fiction' },
  { label: 'Mystery', subject: 'Detective and mystery stories', group: 'Fiction' },
  { label: 'Cozy mystery', subject: 'cozy mystery', group: 'Fiction' },
  { label: 'Crime', subject: 'Fiction, crime', group: 'Fiction' },
  { label: 'Horror', subject: 'Horror fiction', group: 'Fiction' },
  { label: 'Paranormal', subject: 'paranormal', group: 'Fiction' },
  { label: 'Young adult', subject: 'young adult fiction', group: 'Fiction' },
  { label: "Children's", subject: 'juvenile fiction', group: 'Fiction' },
  { label: 'Historical fiction', subject: 'Fiction, historical, general', group: 'Fiction' },
  { label: 'Classics', subject: 'Fiction, classics', group: 'Fiction' },
  { label: 'Literary fiction', subject: 'literary fiction', group: 'Fiction' },
  { label: 'Adventure', subject: 'adventure', group: 'Fiction' },
  { label: 'Graphic novels', subject: 'graphic novels', group: 'Fiction' },
  { label: 'Manga', subject: 'manga', group: 'Fiction' },
  { label: 'True crime', subject: 'true crime', group: 'Nonfiction' },
  { label: 'Poetry', subject: 'poetry', group: 'Nonfiction' },
  { label: 'Biography', subject: 'biography', group: 'Nonfiction' },
  { label: 'Memoir', subject: 'memoir', group: 'Nonfiction' },
  { label: 'Self-help', subject: 'self-help', group: 'Nonfiction' },
  { label: 'Business', subject: 'business', group: 'Nonfiction' },
  { label: 'Philosophy', subject: 'philosophy', group: 'Nonfiction' },
  { label: 'Nonfiction', subject: 'nonfiction', group: 'Nonfiction' },
];
const genreId = (label: string) => norm(label).replace(/ /g, '-');

/** Works listed under their original-language title ("Le petit prince") get their English edition's title and cover. */
function englishEdition(d: OLDoc): OLDoc {
  const e = d.editions?.docs?.[0];
  const foreign = !foreignOk(d.title, '') || /^(le|la|les|el|los|las|il|lo|gli|die|der|das|une|un|ein|eine|vingt|os|het)\s/i.test(d.title);
  if (!foreign || !e?.title || !e.language?.includes('eng')) return d;
  return { ...d, title: e.title.split(' / ').pop()!.trim(), cover_i: e.cover_i ?? d.cover_i, language: ['eng'] };
}

const genreCache = new TTLCache<{ results: SearchResult[]; hints: Hints; hasMore: boolean; label: string }>(1000 * 60 * 60, 40, 'genre', true);

/** A browsable list: an Open Library query sorted by reading-log count. */
interface BrowseList {
  q: string;
  label: string;
}
/** Shown before anything is searched or picked: the most-read English books overall. */
const POPULAR: BrowseList = { q: 'language:eng', label: 'Most popular' };

/** Most-read books in a genre (or overall for `id` ''), one page at a time (covers cleaned outside the cache). */
async function browse(id: string, page = 0): Promise<SearchPage> {
  const g = GENRES.find((x) => genreId(x.label) === id);
  const list = id ? g && { q: `subject:"${g.subject}"`, label: `Most popular · ${g.label}` } : POPULAR;
  if (!list) return { results: [], hasMore: false, kind: 'genre' };
  const [p] = await Promise.all([timed('genre list', genrePage(list, page)), loadIndex()]);
  applyHints(p.hints);
  const shown = await showPage(p.results);
  // Warm the next page (list + covers) so scrolling doesn't wait for it.
  if (p.hasMore) void genrePage(list, page + 1).then((n) => (applyHints(n.hints), cleanPage(n.results, Date.now() + REFINE_WAIT))).catch(() => {});
  return { hasMore: p.hasMore, kind: 'genre', label: p.label, ...shown };
}

function genrePage(list: BrowseList, page: number) {
  return genreCache.wrap(`${list.q}|${page}`, async () => {
    const params = { q: list.q, sort: 'readinglog', limit: String(GENRE_PAGE), offset: String(page * GENRE_PAGE), lang: 'en', fields: OL_FIELDS };
    const [data] = await Promise.all([fetchJson<{ docs: OLDoc[]; numFound: number }>('https://openlibrary.org/search.json?' + new URLSearchParams(params), 10000), loadIndex()]);
    return {
      ...toResults(toBooks(data.docs.map(englishEdition), '')),
      hasMore: (page + 1) * GENRE_PAGE < data.numFound && page < 30,
      label: list.label,
    };
  });
}

// ---------- Apple Books covers ----------

interface AppleBook {
  trackId?: number;
  trackName?: string;
  artistName?: string;
  artworkUrl100?: string;
  userRatingCount?: number;
}

const appleCache = new TTLCache<AppleBook[]>(1000 * 60 * 60);

/** One Apple Books (iTunes Search API) query for ebooks, in the US store or another one ("de"). */
function appleSearch(term: string, country = 'us'): Promise<AppleBook[]> {
  return appleCache.wrap(`${country}|${norm(term)}`, async () => {
    const params = new URLSearchParams({ term, media: 'ebook', entity: 'ebook', country, limit: '25' });
    return (await fetchJson<{ results?: AppleBook[] }>('https://itunes.apple.com/search?' + params, 6000)).results ?? [];
  });
}

/** Apple artwork URLs end in a size ("…/100x100bb.jpg"); any bounding box can be requested. */
const appleArt = (url: string, px: number) => url.replace(/\/\d+x\d+bb\.\w+$/, `/${px}x${px}bb.jpg`);

/** Title + author keys of an Apple ebook (also without a subtitle: "Dune: Book One…"). */
function appleKeys(a: AppleBook): string[] {
  if (!a.trackName || !a.artistName || !a.artworkUrl100) return [];
  if (JUNK_TITLE.test(a.trackName) || OMNIBUS.test(a.trackName) || TIE_IN.test(a.trackName)) return [];
  const aKey = authorKey(a.artistName);
  const titles = [a.trackName, a.trackName.split(':')[0]];
  return [...new Set(titles.map((t) => `${fuzzyKey(t)}|${aKey}`))];
}

/** Apple Books' cover of a book (same title and author; Apple's own order decides between editions): one Apple query. */
async function appleCover(title: string, author: string): Promise<string | undefined> {
  const key = `${fuzzyKey(title)}|${authorKey(author)}`;
  const hit = (await appleSearch(`${title} ${author}`)).find((a) => appleKeys(a).includes(key));
  return hit && appleArt(hit.artworkUrl100!, 1000);
}

/**
 * Last resort when Open Library finds nothing (or fails): one Apple Books
 * query in the German store, which sells English ebooks too and has the German
 * books Open Library lacks. Books with every query word in their title or
 * author, not junk, one per title and author, most rated first. They have no
 * Open Library record, so no other covers and no related books.
 */
async function appleFallback(q: string): Promise<SearchResult[]> {
  const qTok = tokens(q).filter((t) => !STOP.has(t));
  const last = qTok[qTok.length - 1];
  const seen = new Set<string>();
  const books = (await appleSearch(q, 'de')).filter((a) => {
    const keys = appleKeys(a);
    if (!keys.length || seen.has(keys[0])) return false;
    seen.add(keys[0]);
    const aKey = authorKey(a.artistName);
    // Guides name the book's author in their title ("Tschick von Wolfgang Herrndorf"); a book doesn't.
    if (aKey && new RegExp(`\\b(by|von) ([a-z]+ )*${aKey}\\b`).test(norm(a.trackName!))) return false;
    // Papers about a book quote its title ('"Tschick" als Bildungsroman?'); translations are left out as on Open Library.
    if (/["“”„«»]/.test(a.trackName!) || !foreignOk(a.trackName!, q, true)) return false;
    const words = tokens(`${a.trackName} ${a.artistName}`);
    return qTok.every((t) => words.includes(t) || (t === last && words.some((w) => w.startsWith(t))));
  });
  // As on Open Library: a widely rated exact match hides books with under a tenth of its ratings that only contain the query.
  const qKey = titleKey(q);
  const isExact = (a: AppleBook) => titleKey(displayTitle(a.trackName!)) === qKey;
  const famous = Math.max(0, ...books.filter(isExact).map((a) => a.userRatingCount ?? 0));
  return books
    .filter((a) => famous < 50 || isExact(a) || (a.userRatingCount ?? 0) * 10 >= famous)
    .sort((a, b) => (b.userRatingCount ?? 0) - (a.userRatingCount ?? 0))
    .slice(0, MAX_RESULTS)
    .map((a) => {
      const title = displayTitle(a.trackName!);
      const image = appleArt(a.artworkUrl100!, 1000);
      return { id: `apple:${a.trackId}`, title, subtitle: a.artistName, image, thumb: appleArt(a.artworkUrl100!, 300), altRef: encodeRef({ t: title, a: a.artistName, ap: image }) };
    });
}

// ---------- entry point ----------

type Cached = { results: SearchResult[]; hints: Hints; kind: SearchPage['kind']; label?: string; partial?: boolean };
const searchCache = new TTLCache<Cached>(1000 * 60 * 30, 150, 'search', true);

/** The search on Open Library: an author's books, or the books matching a title or series. */
async function openLibraryResults(q: string): Promise<Cached> {
  const authorP = timed('author lookup', detectAuthor(q)).catch(() => null);
  // The index (for covers) loads alongside Open Library's search.
  const [title] = await Promise.all([timed('open library search', titleSearch(q)), loadIndex()]);
  let { ranked, series, exact, books } = title;
  // The author lookup runs alongside; it gets a little extra time, not a full wait.
  const author = await within(authorP, 500, 'slow' as const);
  const authorSlow = author === 'slow';
  if ((!author || authorSlow) && !ranked.length) {
    const full = await timed('abbreviation', expandAcronym(q, books));
    if (full) ({ ranked, series, exact } = await titleSearch(full));
  }
  if (author && !authorSlow) {
    return { ...toResults(await timed('author books', authorBooks(author, q, ranked))), kind: 'author', label: `Books by ${author.name}` };
  }
  const until = Date.now() + SERIES_WAIT;
  warmCovers(ranked.slice(0, MAX_RESULTS + 6).map((x) => x.b));
  const picked = await pickTitleResults(ranked, series, exact, q, until);
  const listed = toResults(picked.books.slice(0, MAX_RESULTS));
  return { ...listed, kind: 'title', partial: picked.partial || authorSlow };
}

async function search(rawQ: string, page = 0): Promise<SearchPage> {
  const q = rawQ.trim().replace(/\s+/g, ' ');
  if (!q) return { results: [], hasMore: false, kind: 'title' };

  const full = await searchCache.wrap(
    norm(q),
    async (): Promise<Cached> => {
      const found = await openLibraryResults(q).catch((err: unknown) => ({ err }));
      if ('err' in found || !found.results.length) {
        // Nothing on Open Library, or it failed (down, or refusing this machine for a while): Apple Books.
        const results = await timed('apple fallback', appleFallback(q)).catch(() => [] as SearchResult[]);
        // After a failure, kept only briefly (partial): Open Library may answer next time.
        if (results.length) return { results, hints: { s: [], a: [], r: [] }, kind: 'title', partial: 'err' in found };
        if ('err' in found) throw found.err;
      }
      return found;
    },
    (r) => (r.partial ? 1000 * 60 : undefined),
  );
  applyHints(full.hints);
  const start = page * PAGE_SIZE;
  const hasMore = start + PAGE_SIZE < full.results.length;
  const shown = await timed('covers', showPage(full.results.slice(start, start + PAGE_SIZE)));
  // Warm the next page's covers so scrolling doesn't wait for them.
  if (hasMore) void cleanPage(full.results.slice(start + PAGE_SIZE, start + 2 * PAGE_SIZE), Date.now() + REFINE_WAIT).catch(() => {});
  return { kind: full.kind, label: full.label, hasMore, ...shown };
}

// ---------- other covers ----------

const altCache = new TTLCache<CoverOption[]>(1000 * 60 * 60);

const flawCache = new TTLCache<CoverFlaws | null>(1000 * 60 * 60 * 24, 5000, 'cover-flaws', true);
/** The cover's pixel check (see coverCheck.ts), decoded small in the browser; null if it can't be done. */
const pixelFlaws = (id: number) =>
  flawCache.wrap(String(id), async () => {
    if (typeof createImageBitmap === 'undefined' || typeof OffscreenCanvas === 'undefined') return null;
    try {
      const res = await fetch(coverImageUrl(id), { signal: AbortSignal.timeout(5000) });
      if (!res.ok) return null;
      const bmp = await createImageBitmap(await res.blob(), { resizeWidth: CHECK_WIDTH, resizeQuality: 'medium' });
      const ctx = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(bmp, 0, 0);
      return coverFlaws(ctx.getImageData(0, 0, bmp.width, bmp.height));
    } catch {
      return null;
    }
  });

/** "Del Rey · 2005": what an edition's cover can be told apart by (Open Library has no per-edition ratings). */
const editionLabel = (e: OLEdition | undefined) => (e ? [e.publishers?.[0], yearOf(e)].filter(Boolean).join(' · ') || undefined : undefined);

/**
 * At most MAX_ALTERNATIVES covers: Apple Books' cover first (one Apple query
 * by title and author), then the Open Library cover shown in the results,
 * then the best other edition covers in the book's language (same order as cleanCover():
 * the book's own title, English-tagged, not near a tie-in; newest first
 * within that). Each candidate's metadata (from the tolerant covers host:
 * skips scans, tiny and non-portrait images) and pixels (pixelFlaws(): framed
 * photos and title pages go last) are checked in parallel, 8 at a time, and
 * checking stops as soon as there are enough. A few spares are returned because the browser
 * drops visual duplicates; it shows MAX_ALTERNATIVES.
 */
async function alternatives(refStr: string): Promise<CoverOption[]> {
  const ref = decodeRef(refStr);
  if (!ref.w) return [];
  return altCache.wrap(refStr, async () => {
    const tKey = titleKey(coreTitle(ref.t));
    const appleP = ref.ap ? Promise.resolve(ref.ap) : ref.a ? appleCover(ref.t, ref.a).catch(() => undefined) : Promise.resolve(undefined);
    const eds = await workEditions(ref.w!, true).catch(() => [] as OLEdition[]);
    const rank = editionRanker(eds, tKey);
    const lang = bookLanguage(eds);
    const editionOf = new Map<number, OLEdition>();
    for (const e of eds) for (const c of e.covers ?? []) if (c > 0 && !editionOf.has(c)) editionOf.set(c, e);
    const candidates = [
      ...new Set(
        eds
          .filter((e) => isClean(e) && inLanguage(e, tKey, lang) && !(e.title && (JUNK_TITLE.test(e.title) || OMNIBUS.test(e.title))))
          .map((e) => ({ id: e.covers?.find((c) => c > 0), r: rank(e), y: yearOf(e) ?? 0 }))
          .sort((a, b) => a.r - b.r || b.y - a.y)
          .map((x) => x.id)
          .concat(altCovers.get(ref.w!))
          .filter((c): c is number => !!c && c !== ref.c),
      ),
    ];
    const want = MAX_ALTERNATIVES + 1; // spares for the browser's duplicate check
    const picked: number[] = [];
    // Framed (photos of a copy, bordered scans) and blank covers: only if there aren't enough others.
    const flawed: number[] = [];
    for (let i = 0; i < candidates.length && i < 24 && picked.length < want; i += 8) {
      const batch = candidates.slice(i, i + 8);
      const res = await mapLimit(batch, 8, async (id) => {
        const [meta, flaws] = await Promise.all([coverMeta(id), pixelFlaws(id)]);
        return portrait(meta, 200) ? (cleanPixels(flaws) ? 'ok' : 'flawed') : 'bad';
      });
      batch.forEach((id, j) => (res[j] === 'ok' ? picked : res[j] === 'flawed' ? flawed : []).push(id));
    }
    const ol = (id: number, label?: string): CoverOption => ({ image: olCover(id), thumb: coverImageUrl(id), label });
    const out: CoverOption[] = [];
    const ap = await appleP;
    if (ap) out.push({ image: ap, thumb: appleArt(ap, 300), label: 'Apple Books' });
    if (ref.c) out.push(ol(ref.c, editionLabel(editionOf.get(ref.c))));
    for (const id of [...picked, ...flawed].slice(0, want)) out.push(ol(id, editionLabel(editionOf.get(id))));
    return out;
  });
}

// ---------- related books ----------

const RELATED_SERIES = 9;
const RELATED_AUTHOR = 6;
/** How long related books wait for cover checks (slower ones finish in the background, cached). */
const RELATED_COVER_WAIT = 1500;
/** A series entry's volume number at its end: "#1", ", 1", "; bk. 2", "(Book 3)", ", II". */
const SERIES_NO = /[\s,;:#(\-–—.]*(?:\b(?:book|bk|vol|volume|part|no|number|tome)\b\.?\s*)?#?\s*(?:\d+(?:\.\d+)?|\b[ivx]{1,4}\b)\s*\)?\s*$/i;
/** Publisher lines filed as series ("Penguin Classics", "Everyman's Library", "Fantasy Masterworks 12"). */
const IMPRINT = /\b(classics?|library|editions?|books|press|publishing|paperbacks?|imprint|collection|masterworks|bestsellers?)\b/i;

/**
 * The series a work belongs to, from its editions' series field (in the book's language): the
 * name most of them give, minus any volume number. The name must come with a
 * volume number in at least one edition, of any language (publisher lines
 * rarely have one): Skyward's English editions say just "Skyward", its French
 * one "Skyward I".
 */
export function seriesName(eds: OLEdition[], tKey: string): string | undefined {
  const counts = new Map<string, { name: string; n: number }>();
  const numbered = new Set<string>();
  const lang = bookLanguage(eds);
  for (const e of eds) {
    const own = inLanguage(e, tKey, lang);
    for (const raw of e.series ?? []) {
      const m = raw.match(SERIES_NO);
      const hasNo = !!m && !!m[0].trim();
      const name = (hasNo ? raw.slice(0, m!.index) : raw).replace(/[\s,;:(\-–—.]+$/, '').trim();
      const key = norm(name).replace(/^the /, '');
      if (key.length < 3 || IMPRINT.test(name)) continue;
      if (hasNo) numbered.add(key);
      if (!own) continue;
      const c = counts.get(key) ?? { name, n: 0 };
      c.n++;
      counts.set(key, c);
    }
  }
  return [...counts.entries()]
    .filter(([k]) => numbered.has(k))
    .map(([, c]) => c)
    .sort((a, b) => b.n - a.n)[0]?.name;
}

const relatedCache = new TTLCache<{ label: string; results: SearchResult[]; hints: Hints }[]>(1000 * 60 * 60, 100, 'related', true);

/**
 * Books related to one book: the rest of its series (publication order, when
 * its editions name a series and the series lookup finds at least one other
 * book), then the author's most-read other books. A few of each.
 */
async function related(refStr: string): Promise<RelatedGroup[]> {
  const ref = decodeRef(refStr);
  if (!ref.w || !ref.a) return [];
  const groups = await relatedCache.wrap(ref.w, async () => {
    const author = ref.a!;
    const aKey = authorKey(author);
    const self = `${fuzzyKey(ref.t)}|${aKey}`;
    const [eds] = await Promise.all([workEditions(ref.w!, true), loadIndex()]);
    const authorId = eds.flatMap((e) => e.authors ?? []).map((a) => a.key.split('/').pop()!)[0];
    const series = seriesName(eds, titleKey(coreTitle(ref.t)));
    const lead = { author, aKey, authorId } as Book;
    const [inSeries, byAuthor] = await Promise.all([
      series ? seriesBooks(series, lead).catch(() => [] as Book[]) : ([] as Book[]),
      authorId ? topBooksBy(authorId, author, 100).catch(() => [] as Book[]) : ([] as Book[]),
    ]);
    const isSelf = (b: Book) => b.key === self || b.work === ref.w;
    // Records titled just the series name (+ a number) are collections of it.
    const sKey = series && norm(series).replace(/^the /, '');
    const isSet = (b: Book) => !!sKey && norm(b.title).replace(SERIES_NO, '').replace(/^the /, '').trim() === sKey;
    const seriesList = inSeries
      .filter((b) => !isSelf(b) && !isSet(b))
      .sort((a, b) => (a.year ?? 9999) - (b.year ?? 9999) || byPopularity(a, b))
      .slice(0, RELATED_SERIES);
    const taken = new Set(seriesList.map((b) => b.key));
    const authorList = byAuthor
      .filter((b) => !isSelf(b) && !isSet(b) && !taken.has(b.key))
      .sort(byPopularity)
      .slice(0, seriesList.length ? RELATED_AUTHOR : RELATED_AUTHOR + 3);
    return [
      { label: series ?? '', books: seriesList },
      { label: `More by ${author}`, books: authorList },
    ]
      .filter((g) => g.books.length)
      .map((g) => ({ label: g.label, ...toResults(g.books) }));
  });
  return Promise.all(
    groups.map(async (g) => {
      applyHints(g.hints);
      return { label: g.label, results: await cleanPage(g.results, Date.now() + RELATED_COVER_WAIT) };
    }),
  );
}

export const booksProvider: Provider = {
  info: {
    id: 'books',
    label: 'Books',
    defaultAspect: 'book',
    searchPlaceholder: 'Title or author…',
    genres: GENRES.map((g) => ({ id: genreId(g.label), label: g.label, group: g.group })),
  },
  search,
  quick,
  browse,
  alternatives,
  related,
};

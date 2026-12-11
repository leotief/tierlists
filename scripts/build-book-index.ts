// Builds public/data/books.json: the most-read books on Open Library (English,
// or only published in German),
// each with one cover chosen as the best default. The site loads it for
// instant search results and uses its covers wherever these books appear.
//
//   node scripts/build-book-index.ts           (all steps)
//   node scripts/build-book-index.ts popular   (only the first step)
//
// Input: Open Library's monthly data dumps (https://openlibrary.org/developers/dumps),
// downloaded into .cache/book-index/ (git-ignored, ~17 GB):
//   curl -L -o .cache/book-index/<name>.txt.gz https://openlibrary.org/data/ol_dump_<name>_latest.txt.gz
//   for <name> in reading-log, redirects, works, editions, authors, covers_metadata
// All data comes from the dumps; the only requests are the cover images for
// the pixel checks (see Cover below), never to openlibrary.org.
//
// Each step's output is cached there too, so changing the rules below only
// reruns the cheap last steps. Delete a step's .json file to redo it.
//
// Rules (the same ones the live search uses, imported from books.ts):
// - Popularity: reading-log entries (want to read, reading, read) per work,
//   with merged (redirected) works counted under the work they became.
// - Left out: junk titles (summaries, box sets, study guides…), omnibus
//   editions, bogus authors, derivative works, works in neither English nor
//   only German. German-only works keep their German title and get a German
//   edition's cover; others listed under a foreign original title take their
//   English edition's title, and keep the original for search ("Tintenherz").
// - Duplicate works of the same book (same author and near-identical title) are merged.
// - Series: the name its editions in the book's language give, numbered in some edition (as the
//   live search reads it), so instant results find "the witcher". Names whose
//   books are less than two-thirds one author's are publisher lines and dropped.
// - Cover: among editions in the book's language that aren't tie-ins, audiobooks or junk,
//   with a portrait cover at least 150×220 (and not taller than 1:2: those are
//   phone screenshots): the book's own title first (not "The Annotated
//   Hobbit"), not near a tie-in's year, English-tagged; then images not shaped
//   like a PDF page (exactly A4/Letter, often a title page or text; see
//   oddShape); then editions the Internet Archive didn't scan from a library
//   copy (their covers are often dark scans with stickers; the dumps can't
//   tell for sure, this is the best sign they have); then sharp (≥ 300px
//   wide); then the edition most readers logged (the best-known one); then the
//   work's own cover (what openlibrary.org shows); then the newest. Books with
//   no such cover are left out. Then the pixels of the best few are checked
//   (src/providers/coverCheck.ts) and the first that isn't a photo of a copy
//   with background around it, a bordered scan or a title page wins.
//   Those images are the only download: from archive.org's cover zips, or
//   covers.openlibrary.org (by cover id, which isn't rate-limited) for old
//   covers; never openlibrary.org. Results are cached in cover-checks.json.

import { spawnSync } from 'node:child_process';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { createGunzip } from 'node:zlib';
import {
  bogusAuthor,
  bookLanguage,
  coreTitle,
  displayTitle,
  editionRanker,
  foreignOk,
  fuzzyKey,
  isClean,
  inLanguage,
  JUNK_TITLE,
  oddShape,
  OMNIBUS,
  seriesName,
  yearOf,
  type BookIndexFile,
  type OLEdition,
} from '../src/providers/books.ts';
import { CHECK_WIDTH, coverFlaws, coverImageUrl, type Pixels } from '../src/providers/coverCheck.ts';
import { authorKey, mapLimit, norm, titleKey, tokens } from '../src/providers/util.ts';

const BOOKS = 50000;
/** Works considered (more than BOOKS: many are left out or merged). */
const CANDIDATES = 75000;
const DIR = new URL('../.cache/book-index/', import.meta.url);
const OUT = new URL('../public/data/books.json', import.meta.url);

const file = (name: string) => new URL(name, DIR);
const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...a);

async function* lines(name: string): AsyncGenerator<string> {
  const path = file(name);
  if (!existsSync(path)) throw new Error(`Missing ${path.pathname}: download it first (see the top of this script).`);
  const rl = createInterface({ input: createReadStream(path).pipe(createGunzip()), crlfDelay: Infinity });
  let n = 0;
  for await (const line of rl) {
    if (++n % 5_000_000 === 0) log(`  ${name}: ${n / 1_000_000}M lines`);
    yield line;
  }
}

/** Run a step once; its result is cached as JSON. */
async function step<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const path = file(`${name}.json`);
  if (existsSync(path)) {
    log(`${name}: cached`);
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  }
  log(`${name}: running`);
  const v = await fn();
  writeFileSync(path, JSON.stringify(v));
  log(`${name}: done`);
  return v;
}

// ---------- 1. popularity ----------

interface Popular {
  /** [work key, reading-log entries], most read first. */
  works: [string, number][];
  /** Edition key -> reading-log entries naming that edition (editions of candidate works). */
  editionLogs: Record<string, number>;
  /** Merged-away work key -> candidate work key. */
  aliases: Record<string, string>;
}

const popular = () =>
  step<Popular>('popular', async () => {
    const redirect = new Map<string, string>();
    for await (const line of lines('redirects.txt.gz')) {
      const [, key, , , json] = line.split('\t');
      if (!key?.startsWith('/works/') && !key?.startsWith('/books/')) continue;
      const loc = (JSON.parse(json) as { location?: string }).location;
      if (loc) redirect.set(key, loc);
    }
    const resolve = (k: string) => {
      for (let i = 0; i < 10 && redirect.has(k); i++) k = redirect.get(k)!;
      return k;
    };
    const workLogs = new Map<string, number>();
    const edLogs = new Map<string, number>();
    const edWork = new Map<string, string>();
    for await (const line of lines('reading-log.txt.gz')) {
      const [w, e] = line.split('\t');
      if (!w) continue;
      const work = resolve(w);
      workLogs.set(work, (workLogs.get(work) ?? 0) + 1);
      if (e) {
        const ed = resolve(e);
        edLogs.set(ed, (edLogs.get(ed) ?? 0) + 1);
        edWork.set(ed, work);
      }
    }
    const works = [...workLogs].sort((a, b) => b[1] - a[1]).slice(0, CANDIDATES);
    const top = new Set(works.map(([k]) => k));
    const editionLogs: Record<string, number> = {};
    for (const [ed, n] of edLogs) if (top.has(edWork.get(ed)!)) editionLogs[ed] = n;
    const aliases: Record<string, string> = {};
    for (const k of redirect.keys()) if (k.startsWith('/works/') && top.has(resolve(k))) aliases[k] = resolve(k);
    log(`  ${workLogs.size} works logged; #${CANDIDATES} has ${works[works.length - 1][1]} entries`);
    return { works, editionLogs, aliases };
  });

// ---------- 2. works ----------

interface Work {
  key: string;
  title: string;
  author?: string;
  covers?: number[];
  firstYear?: number;
}

const works = (pop: Popular) =>
  step<Work[]>('works', async () => {
    const want = new Set(pop.works.map(([k]) => k));
    const out: Work[] = [];
    for await (const line of lines('works.txt.gz')) {
      const tab = line.indexOf('\t');
      const key = line.slice(tab + 1, line.indexOf('\t', tab + 1));
      if (!want.has(key)) continue;
      const r = JSON.parse(line.slice(line.lastIndexOf('\t') + 1)) as {
        title?: string;
        authors?: { author?: { key?: string } | string; key?: string }[];
        covers?: number[];
        first_publish_date?: string;
      };
      if (!r.title) continue;
      const a = r.authors?.[0];
      const author = typeof a?.author === 'object' ? a.author.key : typeof a?.author === 'string' ? a.author : a?.key;
      const firstYear = Number(r.first_publish_date?.match(/\b(1[5-9]|20)\d\d\b/)?.[0]) || undefined;
      out.push({ key, title: r.title, author, covers: r.covers?.filter((c) => c > 0).slice(0, 3), firstYear });
    }
    return out;
  });

// ---------- 3. editions (streamed to a JSON-lines file: there are many) ----------

/** OLEdition plus its key and work. */
type Edition = OLEdition & { key: string; work: string; scanned?: boolean };

async function editions(pop: Popular): Promise<Map<string, Edition[]>> {
  const path = file('editions.jsonl');
  if (!existsSync(path)) {
    log('editions: running (the largest dump; this takes a while)');
    const want = new Set(pop.works.map(([k]) => k));
    const tmp = file('editions.jsonl.part');
    const out = createWriteStream(tmp);
    let kept = 0;
    for await (const line of lines('editions.txt.gz')) {
      const at = line.indexOf('"works": [{"key": "');
      if (at < 0) continue;
      const start = at + 19;
      const w = line.slice(start, line.indexOf('"', start));
      const work = want.has(w) ? w : pop.aliases[w];
      if (!work) continue;
      const r = JSON.parse(line.slice(line.lastIndexOf('\t') + 1)) as OLEdition & { key: string; ocaid?: string };
      const e: Edition = {
        key: r.key,
        work,
        title: r.title,
        subtitle: r.subtitle,
        edition_name: r.edition_name,
        covers: r.covers?.filter((c) => c > 0).slice(0, 2),
        languages: r.languages,
        physical_format: r.physical_format,
        publish_date: r.publish_date,
        publishers: r.publishers?.slice(0, 1),
        series: r.series?.slice(0, 3),
        scanned: r.ocaid ? true : undefined,
      };
      if (!out.write(JSON.stringify(e) + '\n')) await new Promise((r) => out.once('drain', r));
      kept++;
    }
    await new Promise<void>((r) => out.end(r));
    const { renameSync } = await import('node:fs');
    renameSync(tmp, path);
    log(`editions: done (${kept} editions kept)`);
  } else log('editions: cached');
  const byWork = new Map<string, Edition[]>();
  const rl = createInterface({ input: createReadStream(path), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line) continue;
    const e = JSON.parse(line) as Edition;
    const list = byWork.get(e.work);
    if (list) list.push(e);
    else byWork.set(e.work, [e]);
  }
  return byWork;
}

// ---------- 4. authors ----------

const authors = (ws: Work[]) =>
  step<Record<string, string>>('authors', async () => {
    const want = new Set(ws.map((w) => w.author).filter(Boolean));
    const out: Record<string, string> = {};
    for await (const line of lines('authors.txt.gz')) {
      const tab = line.indexOf('\t');
      const key = line.slice(tab + 1, line.indexOf('\t', tab + 1));
      if (!want.has(key)) continue;
      const r = JSON.parse(line.slice(line.lastIndexOf('\t') + 1)) as { name?: string; personal_name?: string };
      const name = r.name ?? r.personal_name;
      if (name) out[key] = name;
    }
    return out;
  });

// ---------- 5. cover sizes ----------

const coverSizes = (ws: Work[], eds: Map<string, Edition[]>) =>
  step<Record<string, [number, number]>>('cover-sizes', async () => {
    const want = new Set<number>();
    for (const w of ws) for (const c of w.covers ?? []) want.add(c);
    for (const list of eds.values()) for (const e of list) for (const c of e.covers ?? []) want.add(c);
    const out: Record<string, [number, number]> = {};
    for await (const line of lines('covers_metadata.txt.gz')) {
      const [id, w, h] = line.split('\t');
      if (want.has(Number(id))) out[id] = [Number(w), Number(h)];
    }
    log(`  sizes for ${Object.keys(out).length} of ${want.size} covers`);
    return out;
  });

// ---------- 6. books and their cover candidates ----------

interface Candidate {
  id: number;
  tier: number;
  /** From an edition the Internet Archive scanned (its cover may be a scan). */
  scanned: boolean;
  /** Shaped like a PDF page or a phone screenshot (often not a cover at all). */
  odd: boolean;
  sharp: boolean;
  logs: number;
  workCover: boolean;
  year: number;
}

interface IndexEntry {
  work: string;
  title: string;
  author: string;
  aKey: string;
  year: number;
  readers: number;
  /** The series its editions name (numbered in at least one edition) ("The Witcher"), if any. */
  series?: string;
  /** Its original title, when the one shown is its English edition's ("Tintenherz" for Inkheart). */
  orig?: string;
  /** Only published in German (no record merged into it has English editions). */
  german: boolean;
  candidates: Candidate[];
}

const FOREIGN_ARTICLE = /^(le|la|les|el|los|las|il|lo|gli|die|der|das|une|un|ein|eine|os|het)\s/i;
const junk = (t: string) => JUNK_TITLE.test(t) || OMNIBUS.test(t) || t.includes(' / ');

function buildEntries(pop: Popular, ws: Work[], eds: Map<string, Edition[]>, names: Record<string, string>, sizes: Record<string, [number, number]>): IndexEntry[] {
  const readers = new Map(pop.works);
  const byKey = new Map(ws.map((w) => [w.key, w]));
  const authorKeys = new Set(Object.values(names).map((n) => authorKey(n)).filter((k) => k.length >= 4));
  const entries: IndexEntry[] = [];
  const merged = new Map<string, IndexEntry>();
  /** fuzzyKey(original title) + "|" + author key -> English entry listed under another title. */
  const byOrig = new Map<string, IndexEntry>();
  const dropped: Record<string, number> = {};
  const drop = (why: string) => void (dropped[why] = (dropped[why] ?? 0) + 1);
  // English vocabulary from the data: words in English editions' titles, counted once per work.
  const english = new Map<string, number>();
  for (const list of eds.values()) {
    const ws = new Set(list.filter((e) => e.title && e.languages?.some((l) => l.key === '/languages/eng')).flatMap((e) => tokens(e.title!)));
    for (const w of ws) english.set(w, (english.get(w) ?? 0) + 1);
  }
  const looksEnglish = (t: string) => {
    const ws = tokens(t).filter((w) => w.length > 2);
    return ws.filter((w) => (english.get(w) ?? 0) >= 3).length * 2 >= ws.length;
  };
  const isLower = (t: string) => / \p{Ll}/u.test(t) && !/ \p{Lu}/u.test(t);
  const isUpper = (t: string) => t === t.toUpperCase();

  for (const [key] of pop.works) {
    const w = byKey.get(key);
    if (!w) {
      drop('no work record');
      continue;
    }
    const author = w.author && names[w.author];
    if (!author || bogusAuthor(author)) {
      drop('author');
      continue;
    }
    const list = eds.get(key) ?? [];
    const lang = bookLanguage(list);
    const tagged = list.filter((e) => e.languages?.length);
    const englishTagged = tagged.filter((e) => e.languages!.some((l) => l.key === '/languages/eng'));
    if (tagged.length && !englishTagged.length && lang !== 'ger') {
      drop('not English or German');
      continue;
    }
    // Works listed under their original title ("Le petit prince") take their most-read English edition's title.
    let title = w.title;
    // A title that doesn't read as English and shares no word with the usual English edition title is a translation's ("O Alquimista").
    const words = new Set(tokens(coreTitle(title)));
    const counts = new Map<string, number>();
    for (const e of englishTagged) if (e.title) counts.set(norm(coreTitle(e.title)), (counts.get(norm(coreTitle(e.title))) ?? 0) + 1);
    const usual = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
    const translated = !looksEnglish(title) && !!usual && !tokens(usual).some((t) => words.has(t));
    if (lang === 'eng' && (!foreignOk(title, '') || FOREIGN_ARTICLE.test(title) || translated)) {
      const en = [...englishTagged].sort((a, b) => (pop.editionLogs[b.key] ?? 0) - (pop.editionLogs[a.key] ?? 0)).find((e) => e.title && foreignOk(e.title, ''));
      if (!en?.title) {
        drop('not English');
        continue;
      }
      // Catalogues often lowercase titles ("A man called ove"): then take the same words as capitalised by another edition.
      const same = englishTagged.map((e) => e.title!).filter((t) => t && norm(t) === norm(en.title!) && !isLower(t) && !isUpper(t));
      const best = isLower(en.title) && same.length ? same[0] : en.title;
      title = best.split(' / ').pop()!.trim();
    }
    if (junk(title)) {
      drop('junk title');
      continue;
    }
    const aKey = authorKey(author);
    // Derivatives that name another author ("… by Sarah J. Maas - Book 5").
    const by = norm(title).match(/\bby ([a-z0-9 ]+)/);
    if (by && tokens(by[1]).some((t) => t !== aKey && authorKeys.has(t))) {
      drop('derivative');
      continue;
    }

    const tKey = titleKey(coreTitle(title));
    const rank = editionRanker(list, tKey);
    const cands = new Map<number, Candidate>();
    const add = (id: number, tier: number, scanned: boolean, logs: number, workCover: boolean, year: number) => {
      const size = sizes[id];
      if (!size || size[0] < 150 || size[1] < 220 || size[0] / size[1] > 0.9 || size[0] / size[1] < 0.5) return;
      const prev = cands.get(id);
      if (prev) {
        prev.tier = Math.min(prev.tier, tier);
        prev.scanned &&= scanned;
        prev.logs = Math.max(prev.logs, logs);
        prev.workCover ||= workCover;
        return;
      }
      cands.set(id, { id, tier, scanned, odd: oddShape(size[0], size[1]), sharp: size[0] >= 300, logs, workCover, year });
    };
    const owner = new Map<number, Edition>();
    for (const e of list) for (const c of e.covers ?? []) if (!owner.has(c)) owner.set(c, e);
    const usable = (e: Edition) => isClean(e) && inLanguage(e, tKey, lang) && !(e.title && junk(e.title));
    for (const e of list) {
      const c = e.covers?.[0];
      if (c && usable(e)) add(c, rank(e), !!e.scanned, pop.editionLogs[e.key] ?? 0, false, yearOf(e) ?? 0);
    }
    const wc = w.covers?.[0];
    if (wc) {
      const e = owner.get(wc);
      if (!e) add(wc, 1, false, 0, true, 0);
      else if (usable(e)) add(wc, rank(e), !!e.scanned, pop.editionLogs[e.key] ?? 0, true, yearOf(e) ?? 0);
    }
    const candidates = [...cands.values()].sort(
      (a, b) => a.tier - b.tier || +a.odd - +b.odd || +a.scanned - +b.scanned || +b.sharp - +a.sharp || b.logs - a.logs || +b.workCover - +a.workCover || b.year - a.year,
    );

    const n = readers.get(key) ?? 0;
    const shown = displayTitle(title);
    const orig = titleKey(displayTitle(w.title)) !== titleKey(shown) ? displayTitle(w.title) : undefined;
    const mKey = `${fuzzyKey(title)}|${aKey}`;
    // A German-only record titled like an English one's original title is the same book ("Corpus Delicti",
    // listed in English as "The Method"). Not between English records: Open Library titles all three
    // of Kerstin Gier's Silber books "Silber". Only Latin-script titles and names have a key.
    const oKey = orig && fuzzyKey(orig) && aKey ? `${fuzzyKey(orig)}|${aKey}` : undefined;
    const sameGerman = oKey ? merged.get(oKey) : undefined;
    const same = merged.get(mKey) ?? (lang === 'ger' ? byOrig.get(mKey) : sameGerman?.german ? sameGerman : undefined);
    if (same) {
      // Same book as a more-read work: count its readers and offer its covers too.
      // An English record goes before a German-only one: the book is then shown in English, with its covers first.
      same.readers += n;
      const seen = new Set(same.candidates.map((c) => c.id));
      const extra = candidates.filter((c) => !seen.has(c.id));
      if (same.german && lang === 'eng') {
        same.candidates.unshift(...extra);
        same.german = false;
        if (titleKey(same.title) !== titleKey(shown)) {
          same.orig ??= same.title;
          same.title = shown;
          merged.set(mKey, same);
        }
      } else same.candidates.push(...extra);
      same.series ??= seriesName(list, tKey);
      drop('merged duplicate');
      continue;
    }
    const years = list.map((e) => yearOf(e)).filter((y): y is number => !!y);
    // The work's own first_publish_date is often a reprint's year, and a few editions are misdated:
    // take the earlier of it and the earliest year at least 3 editions share.
    years.sort((a, b) => a - b);
    const shared = years.find((y, i) => years[i + 2] === y) ?? years[0];
    const year = Math.min(w.firstYear ?? Infinity, shared ?? Infinity);
    const entry: IndexEntry = { work: key, title: shown, author, aKey, year: Number.isFinite(year) ? year : 0, readers: n, series: seriesName(list, tKey), orig, german: lang === 'ger', candidates };
    merged.set(mKey, entry);
    if (oKey && !byOrig.has(oKey)) byOrig.set(oKey, entry);
    entries.push(entry);
  }
  log('  left out:', dropped);
  return entries.sort((a, b) => b.readers - a.readers);
}

/**
 * Publisher lines filed as series ("Harlequin Presents", "Oprah's Book Club")
 * span many authors; a real series is (nearly) one author's. Series names
 * whose books are less than two-thirds one author's are dropped.
 */
function dropPublisherSeries(entries: IndexEntry[]) {
  const groups = new Map<string, IndexEntry[]>();
  for (const e of entries) if (e.series) groups.set(titleKey(e.series), [...(groups.get(titleKey(e.series)) ?? []), e]);
  let dropped = 0;
  for (const list of groups.values()) {
    const byAuthor = new Map<string, number>();
    for (const e of list) byAuthor.set(e.aKey, (byAuthor.get(e.aKey) ?? 0) + 1);
    if (Math.max(...byAuthor.values()) * 3 >= list.length * 2) continue;
    for (const e of list) e.series = undefined;
    dropped++;
  }
  log(`  dropped ${dropped} series names spanning many authors`);
}

// ---------- 7. cover pixel checks ----------

/** Cover id -> 0 clean, 1 framed (photo of a copy, margins), 2 blank (title page). Failed downloads aren't stored. */
type Checks = Record<string, 0 | 1 | 2>;
/** Candidates checked per book, best-ranked first, until one is clean. */
const CHECK_DEPTH = 4;

/** An uncompressed BMP (what sips writes) as RGBA. */
function parseBmp(b: Buffer): Pixels {
  const off = b.readUInt32LE(10), w = b.readInt32LE(18), hr = b.readInt32LE(22), bytes = b.readUInt16LE(28) / 8;
  const h = Math.abs(hr), stride = Math.ceil((w * bytes) / 4) * 4;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const row = off + (hr > 0 ? h - 1 - y : y) * stride;
    for (let x = 0; x < w; x++) {
      const i = row + x * bytes, o = (y * w + x) * 4;
      data[o] = b[i + 2];
      data[o + 1] = b[i + 1];
      data[o + 2] = b[i];
      data[o + 3] = 255;
    }
  }
  return { data, width: w, height: h };
}

/** Failed downloads in a row; past 50 the host is refusing us and the step stops (rerun later). */
let failStreak = 0;

/** A cover's medium image: null if it's gone (404), 'failed' if it can't be had right now. */
async function download(id: number): Promise<Buffer | null | 'failed'> {
  // archive.org first (when the cover is there), then the covers host, which also has every cover.
  const urls = [...new Set([coverImageUrl(id), `https://covers.openlibrary.org/b/id/${id}-M.jpg`])];
  for (let attempt = 0; attempt < 3; attempt++) {
    for (const url of urls) {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
        if (res.ok) {
          failStreak = 0;
          return Buffer.from(await res.arrayBuffer());
        }
        if (res.status === 404) return null;
      } catch {
        // network error: try the other host, then again after a pause
      }
    }
    await new Promise((r) => setTimeout(r, 2000 * 2 ** attempt));
  }
  if (++failStreak > 50) throw new Error('cover downloads keep failing (rate-limited?). Rerun later: finished checks are kept.');
  return 'failed';
}

/**
 * Downloads (medium size, 8 at a time, from archive.org or the covers host,
 * never openlibrary.org) and checks the pixels of each book's best-ranked
 * candidates until one is clean. Decoding uses macOS's sips; elsewhere the
 * step is skipped and the best-ranked cover is used. Resumable: results are
 * saved as they come in.
 */
async function checkCovers(entries: IndexEntry[]): Promise<Checks> {
  const path = file('cover-checks.json');
  const checks: Checks = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
  if (spawnSync('sips', ['--help']).error) {
    log('cover checks: skipped (needs macOS sips)');
    return checks;
  }
  const tmp = file('cover-tmp/');
  mkdirSync(tmp, { recursive: true });
  /** Covers that couldn't be downloaded this run: unknown, so their book keeps what is known so far. */
  const failed = new Set<number>();
  const todo = (e: IndexEntry) => {
    for (const c of e.candidates.slice(0, CHECK_DEPTH)) {
      if (failed.has(c.id)) return undefined;
      const r = checks[c.id];
      if (r === undefined) return c.id;
      if (r === 0) return undefined;
    }
    return undefined;
  };
  let round = 0;
  for (;;) {
    const ids = [...new Set(entries.map(todo).filter((c): c is number => c !== undefined))];
    if (!ids.length) break;
    log(`cover checks: round ${++round}, ${ids.length} covers`);
    for (let i = 0; i < ids.length; i += 200) {
      const batch = ids.slice(i, i + 200);
      const got = await mapLimit(batch, 8, async (id) => {
        const buf = await download(id);
        if (buf === 'failed') failed.add(id);
        if (!buf || buf === 'failed') return null;
        writeFileSync(new URL(`${id}.jpg`, tmp), buf);
        return id;
      });
      const ok = got.filter((id): id is number => id !== null);
      for (const id of batch) if (!ok.includes(id) && !failed.has(id)) checks[id] = 0; // gone: nothing to judge, keep its rank
      if (ok.length) {
        spawnSync('sips', ['-s', 'format', 'bmp', '--resampleWidth', String(CHECK_WIDTH), ...ok.map((id) => new URL(`${id}.jpg`, tmp).pathname), '--out', tmp.pathname], { stdio: 'ignore' });
        for (const id of ok) {
          const bmp = new URL(`${id}.bmp`, tmp);
          try {
            const f = coverFlaws(parseBmp(readFileSync(bmp)));
            checks[id] = f.framed ? 1 : f.blank ? 2 : 0;
          } catch {
            checks[id] = 0; // not decodable: keep its rank
          }
          rmSync(bmp, { force: true });
          rmSync(new URL(`${id}.jpg`, tmp), { force: true });
        }
      }
      writeFileSync(path, JSON.stringify(checks));
      if ((i / 200) % 25 === 0) log(`  ${Math.min(i + 200, ids.length)} of ${ids.length}`);
    }
  }
  const flagged = Object.values(checks).filter((v) => v).length;
  log(`cover checks: ${Object.keys(checks).length} checked, ${flagged} framed or blank`);
  return checks;
}

// ---------- 8. write ----------

async function main() {
  const pop = await popular();
  if (process.argv[2] === 'popular') return; // only the first step (needs just the two small dumps)
  const ws = await works(pop);
  const eds = await editions(pop);
  const names = await authors(ws);
  const sizes = await coverSizes(ws, eds);
  const entries = buildEntries(pop, ws, eds, names, sizes);
  log(`${entries.length} books with candidate covers`);

  const usable = entries.filter((e) => e.candidates.length);
  log(`left out ${entries.length - usable.length} books with no usable cover`);
  const kept = usable.sort((a, b) => b.readers - a.readers).slice(0, BOOKS);

  // Each book gets its best-ranked cover that passes the pixel checks (else its best-ranked one).
  const checks = await checkCovers(kept);
  const top = kept.map((e) => ({ e, cover: (e.candidates.slice(0, CHECK_DEPTH).find((c) => checks[c.id] === 0) ?? e.candidates[0]).id }));
  log(`${top.filter(({ e, cover }) => cover !== e.candidates[0].id).length} books got a different cover from the pixel checks`);
  dropPublisherSeries(top.map(({ e }) => e));
  const authorList: string[] = [];
  const authorIdx = new Map<string, number>();
  const books: BookIndexFile['books'] = top.map(({ e, cover }) => {
    if (!authorIdx.has(e.author)) authorIdx.set(e.author, authorList.push(e.author) - 1);
    const row: BookIndexFile['books'][number] = [e.work.replace('/works/', ''), e.title, authorIdx.get(e.author)!, e.year, cover, e.readers];
    if (e.series || e.orig) row.push(e.series ?? '');
    if (e.orig) row.push(e.orig);
    return row;
  });
  const built = new Date().toISOString().slice(0, 10);
  const out: BookIndexFile = { v: 1, built, authors: authorList, books };
  writeFileSync(OUT, JSON.stringify(out));
  log(`wrote ${books.length} books to ${OUT.pathname}`);

  // A contact sheet for eyeballing the covers.
  const sheet = top
    .slice(0, 1000)
    .map(({ e, cover }) => `<figure><img loading="lazy" src="https://covers.openlibrary.org/b/id/${cover}-M.jpg"><figcaption>${e.title.replace(/</g, '&lt;')}<br><small>${e.author}</small></figcaption></figure>`)
    .join('');
  writeFileSync(
    file('preview.html'),
    `<!doctype html><meta charset="utf-8"><style>body{font:12px system-ui;display:grid;grid-template-columns:repeat(auto-fill,120px);gap:12px}img{width:120px;height:180px;object-fit:cover;background:#eee}figure{margin:0}</style>${sheet}`,
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

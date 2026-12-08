// Builds public/data/books.json: the most-read English books on Open Library,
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
// Everything comes from the dumps: the script makes no requests.
//
// Each step's output is cached there too, so changing the rules below only
// reruns the cheap last steps. Delete a step's .json file to redo it.
//
// Rules (the same ones the live search uses, imported from books.ts):
// - Popularity: reading-log entries (want to read, reading, read) per work,
//   with merged (redirected) works counted under the work they became.
// - Left out: junk titles (summaries, box sets, study guides…), omnibus
//   editions, bogus authors, derivative works, non-English works.
// - Duplicate works of the same book (same author and near-identical title) are merged.
// - Series: the name its English editions give, numbered in some edition (as the
//   live search reads it), so instant results find "the witcher". Names whose
//   books are less than two-thirds one author's are publisher lines and dropped.
// - Cover: among English editions that aren't tie-ins, audiobooks or junk,
//   with a portrait cover at least 150×220 (and not taller than 1:2: those are
//   phone screenshots): the book's own title first (not "The Annotated
//   Hobbit"), not near a tie-in's year, English-tagged; then images not shaped
//   like a PDF page (exactly A4/Letter, often a title page or text; see
//   oddShape); then editions the Internet Archive didn't scan from a library
//   copy (their covers are often dark scans with stickers; the dumps can't
//   tell for sure, this is the best sign they have); then sharp (≥ 300px
//   wide); then the edition most readers logged (the best-known one); then the
//   work's own cover (what openlibrary.org shows); then the newest. Books with
//   no such cover are left out.

import { createReadStream, createWriteStream, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { createGunzip } from 'node:zlib';
import {
  bogusAuthor,
  coreTitle,
  displayTitle,
  editionRanker,
  foreignOk,
  fuzzyKey,
  isClean,
  isEnglish,
  JUNK_TITLE,
  oddShape,
  OMNIBUS,
  seriesName,
  yearOf,
  type BookIndexFile,
  type OLEdition,
} from '../src/providers/books.ts';
import { authorKey, norm, titleKey, tokens } from '../src/providers/util.ts';

const BOOKS = 20000;
/** Works considered (more than BOOKS: many are left out or merged). */
const CANDIDATES = 30000;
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
  /** The series its English editions name (numbered in at least one edition) ("The Witcher"), if any. */
  series?: string;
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
    const tagged = list.filter((e) => e.languages?.length);
    const englishTagged = tagged.filter((e) => e.languages!.some((l) => l.key === '/languages/eng'));
    if (tagged.length && !englishTagged.length) {
      drop('not English');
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
    if (!foreignOk(title, '') || FOREIGN_ARTICLE.test(title) || translated) {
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
    const usable = (e: Edition) => isClean(e) && isEnglish(e, tKey) && !(e.title && junk(e.title));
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
    const mKey = `${fuzzyKey(title)}|${aKey}`;
    const same = merged.get(mKey);
    if (same) {
      // Same book as a more-read work: count its readers and offer its covers too.
      same.readers += n;
      const seen = new Set(same.candidates.map((c) => c.id));
      same.candidates.push(...candidates.filter((c) => !seen.has(c.id)));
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
    const entry: IndexEntry = { work: key, title: displayTitle(title), author, aKey, year: Number.isFinite(year) ? year : 0, readers: n, series: seriesName(list, tKey), candidates };
    merged.set(mKey, entry);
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

// ---------- 7. write ----------

async function main() {
  const pop = await popular();
  if (process.argv[2] === 'popular') return; // only the first step (needs just the two small dumps)
  const ws = await works(pop);
  const eds = await editions(pop);
  const names = await authors(ws);
  const sizes = await coverSizes(ws, eds);
  const entries = buildEntries(pop, ws, eds, names, sizes);
  log(`${entries.length} books with candidate covers`);

  // Each book gets its best-ranked cover.
  const chosen = entries.filter((e) => e.candidates.length).map((e) => ({ e, cover: e.candidates[0].id }));
  log(`left out ${entries.length - chosen.length} books with no usable cover`);

  const top = chosen.sort((a, b) => b.e.readers - a.e.readers).slice(0, BOOKS);
  dropPublisherSeries(top.map(({ e }) => e));
  const authorList: string[] = [];
  const authorIdx = new Map<string, number>();
  const books: BookIndexFile['books'] = top.map(({ e, cover }) => {
    if (!authorIdx.has(e.author)) authorIdx.set(e.author, authorList.push(e.author) - 1);
    const row: BookIndexFile['books'][number] = [e.work.replace('/works/', ''), e.title, authorIdx.get(e.author)!, e.year, cover, e.readers];
    if (e.series) row.push(e.series);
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

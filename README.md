# Tier List

A local, no-account tier list maker. It starts with books and is structured so other categories (movies, games, …) can be added later.

It's a purely static website: there is no server. Search runs in each visitor's browser, which calls Open Library and Apple Books directly (both allow cross-origin requests), and lists are stored in the browser.

## Run

```bash
npm install
npm run dev        # http://localhost:5173
```

Node is only needed to develop and build. To publish:

```bash
npm run build      # writes dist/
npm run preview    # optional: try the built site locally
```

Upload `dist/` to any static host (GitHub Pages, Netlify, Cloudflare Pages…). Asset paths are relative, so it also works from a subfolder.


## Features

- Sidebar search (all data from [Open Library](https://openlibrary.org)): a title, a series name ("the first law") or a fan abbreviation like "acotar" shows only the matching books (most-read first), or the whole series; an author's last name ("tolkien") lists all their books. Before anything is typed, the sidebar shows the most-read books overall; the genre picker next to the search box lists a genre's most-read books instead; typing while a genre is picked shows the matching loaded books instantly, while a search over all books runs in the background and adds whatever they miss. Results start appearing as you type, from a list of the 20,000 most-read books bundled with the site, and the full search replaces them a moment later. Each book appears once, with one default cover: for those 20,000 books it is chosen ahead of time (see below), for others it is the cover Open Library shows, with scans and tie-ins swapped out. Long lists load as you scroll.
- Click a result to open its page in the sidebar: the cover, full title and author, then a few related books: the rest of its series (when its English editions name a series that some edition, in any language, gives with a volume number, in publication order, without box sets) and the author's most-read other books. Related books open their own page; Back returns to the previous page, then to the list where you left it. Everything there can be dragged onto a tier too.
- Drag a result onto any tier. While dragging, the other books make room for it where it will land, as when moving a book already on the list. It appears at once with the thumbnail the sidebar already shows; the full cover downloads in the background and replaces it. Clearing the search box clears the results.
- The sidebar has two tabs: Search and Upload. Upload takes your own images (file picker, drop them anywhere on the sidebar, or paste them with Ctrl/Cmd+V while the Upload view is open); they wait in the Upload view, saved with the list, until you drag one onto a tier. Removing an uploaded image from a tier puts it back in the Upload view; its × there deletes it. Click a book on the list to pick another cover (Apple Books' cover first, then up to four English edition covers) or remove it.
- Tiers: add, rename (click the name), recolor (presets or a color picker), move up/down, delete (along with its items, after a confirmation). Open the controls with the `⋯` button that appears when you hover a tier label.
- Drag and drop between tiers, within a tier, or onto the sidebar to remove.
- **Display** settings per list: slot shape (book 2:3 / square / original ratio), fit (fill/crop, fit whole, stretch), gap (0–24px; 0 means covers sit completely flush), size, titles under covers, and tier name size.
- Multiple lists, autosaved to IndexedDB: new, rename, duplicate, delete.
- **Export** / **Import** a list as one `.tierlist.json` file with all images embedded.
- **Download image**: a PNG of the tiers (without the list title) at 2× resolution, rendered from the same DOM you see.

## Ideas

- One sidebar tab per category (Books, Movies, Games…) instead of a single Search tab, once more providers exist. Each tab searches its provider.

## Architecture

```
src/
  providers/types.ts         Provider interface, SearchResult / CoverOption / ProviderInfo  ← add categories here
  providers/books.ts         Open Library search (titles, authors, genres, other covers), bundled index, Apple Books cover in other covers
  providers/index.ts         provider registry
  providers/util.ts          fetch+timeout, TTL cache (optionally saved in localStorage), timings, image size sniffing
public/data/books.json       the bundled index: 20,000 most-read books, each with its chosen cover
scripts/build-book-index.ts  builds it from Open Library's data dumps (npm run build:index)
  api/provider.ts            what the UI calls (wraps the providers, adds cancelling)
  store/db.ts                IndexedDB: lists store + image blob store, image GC
  store/images.ts            blob → object URL cache, store from URL or file
  store/listReducer.ts       all list mutations
  store/useLists.ts          open list, autosave, list switching
  lib/file.ts                .tierlist.json export/import
  lib/exportPng.ts           PNG export (html-to-image)
  lib/distinctCovers.ts      perceptual de-duplication of alternative covers
  components/…               Sidebar, TierRow, ItemContainer, ItemView, ItemEditor, menus
```

**Why no server?** Open Library, its cover host and Apple Books all allow cross-origin requests and need no key, so the browser can call them directly. Covers are downloaded once and stored as Blobs, so the PNG export canvas is never tainted. Rate limits apply per visitor (per IP), not to one shared server. Searches, genre lists, author lookups and cover checks are also saved in localStorage, so they survive reloads (each for its usual lifetime: 30 minutes for searches, an hour for lists, a day for covers). Result lists are saved under a fingerprint of the search code and the bundled index (filled in by `vite.config.ts`), so after a rule change or a new index they are fetched afresh; cover checks are kept. Set localStorage `tierlist:debug` to `1` to log search timings in the console.

**Adding a category**: implement `Provider` (`search`, optional `browse` + `info.genres`, optional `alternatives`, `info`) in `src/providers/`, register it in `providers/index.ts`, and create lists with that `category`. The UI needs no changes. The source must allow cross-origin requests and must not need a secret key (anything in the page is public).

### How book search works

Everything comes from Open Library, except that "Other covers" also offers Apple Books' cover.

0. **Bundled index** (`public/data/books.json`, ~1.4 MB, ~625 KB gzipped, loaded on first use): the 20,000 most-read English books, built offline from Open Library's monthly data dumps by `scripts/build-book-index.ts` (popularity from the reading-log dump; the same junk, language, derivative and duplicate rules as the live search). Works catalogued under their original title ("O Alquimista") take the title of their usual English edition when the original doesn't read as English (judged from the words of English edition titles in the dump), and lowercase catalogue titles take another edition's capitalisation. The year is the earliest of the work's first-published year and the earliest year at least 3 editions share (a few editions are misdated). The live search shows these books under the same title. It does two things. **Instant results**: every keystroke searches it locally (same scoring as below, the last word may be half-typed, authors and abbreviations included; a series name matches its books like their title would, using the series each book's English editions name (with a volume number in at least one edition), so "the witcher" finds the Witcher saga instantly), shown until the full search answers 0.35s after typing stops. **Covers**: wherever one of these books appears (search, genres, authors), it shows the cover chosen for it, with no checks at view time. That cover is picked among clean English editions with a portrait cover at least 150×220 and not taller than 1:2 (those are phone screenshots): the book's own title, not near a tie-in's year and English-tagged first, then images not shaped like a PDF page (exactly A4 or US Letter and large: often a title page or a page of text), then editions the Internet Archive didn't scan from a library copy (whose covers are often dark scans; the dumps can't tell for sure), then sharp (≥ 300px), then the edition most readers logged (the best-known one), then the work's own cover, then the newest. The script makes no requests: everything comes from the dumps. Rebuild it now and then with `npm run build:index` (the script's header says which dumps to download).

1. **Title search**: `search.json` (40 works) → drop junk (box sets, omnibus editions, summaries, study guides, derivative works, translations, bogus author names) → one entry per book (same author + near-identical title are merged) → keep the books whose title is the query or contains it (books that only contain all the query's words are shown only when nothing else matches) → sort by popularity (Open Library reading-log count). Nothing else by the same authors is added. When an exact title match is widely read (≥ 50 readers), other authors' books with under 2% of its readers are dropped (namesakes and tie-in guides of "The Return of the King"), and so are books that only contain the title with under 10% of its readers ("Dune Messiah" stays for "dune", stray duplicate records go). **Series names**: Open Library also matches series metadata, so when one of its top 3 results doesn't contain the query in its title and that author has another such book in the top 8, the query is a series (unless that author has a book titled exactly as the query: "the return of the king" is that book, not The Lord of the Rings; a record titled like the series with under a fifth of the lead book's editions is a box set and doesn't count, so "the witcher" is the series): one more search, limited to that author, finds the author's books matching the series name, and the author's books named in the series' box-set titles are added (that catches volumes whose records don't mention the series: "First Law Trilogy Boxed Set The Blade Itself, Before They Are Hanged, Last Argument of Kings"). Other authors' books that merely contain the series name are dropped; the series' books come first, most-read first. **Speed**: results are shown as soon as Open Library's search answers, with the covers already known; cover checks still running update the covers when done (up to 4s; slower ones finish in the background and are cached). The series lookup gets at most 1s, and the author-name lookup (run alongside the search) at most 0.5s more; a search that missed either is cached for only a minute, so the next search is complete. Searches are cached for 30 minutes.
2. **Author search**: if the query contains the last name of a popular author (`readinglog_count` ≥ 200), the result is that author's books sorted by how many readers have them, then books with the author's name in the title.
3. **Genre browse** (picked in the sidebar, not typed): with no genre (`genre=`) it lists the most-read English books overall (`language:eng`); otherwise each genre in `GENRES` (`books.ts`, published to the UI via `ProviderInfo.genres`) maps to an Open Library subject (stricter publisher categories where the broad tags are noisy), sorted by reading-log count, 40 per page.
4. **Cover** (books not in the bundled index): the one openlibrary.org shows in its search results, which is the best-matching English edition's cover (`editions.cover_i` with `lang=en`). The work's default cover (`cover_i`) is only a fallback. That cover is replaced when it is a **scan of a library copy** (dark, stickers, blacked-out barcode; detected from the cover's metadata, whose `source_url` points at archive.org), **tiny, not portrait, or shaped like a PDF page or a phone screenshot** (also from the metadata), or a **movie/TV tie-in** (edition name or subtitle says so). A bad cover is first swapped for the work's own cover if that one is clean; otherwise the replacement is the best clean English edition cover, preferring the book's own title, English-tagged editions, editions not published within a year of a tie-in edition (unmarked tie-in reprints cluster around the release), and images ≥ 300px wide. Lookups are cached for a day; results show at once and their covers update when the checks finish (see Speed), and the next page is prepared ahead. Books whose cover turns out blank are left out. **Other covers** (only in the cover picker that opens when you click a book on the list) (at most 5): Apple Books' cover first (one iTunes Search API query by title and author per click; ~20 requests per minute are allowed per visitor; matched on title and author, also without the subtitle, never a tie-in, box set or summary), then the cover shown in the results, then the best other English edition covers in the same order as above, newest first. Each is labelled with its publisher and year (Open Library has no ratings per edition). Only cover metadata is checked, to skip scans, tiny and non-portrait images, and checking stops once there are enough; the browser also hides visual duplicates.
5. **Abbreviations**: if a one-word query matches no title ("acotar"), the most-read books of the authors Open Library returned are checked for a title whose initials spell it.

## Data and files

- Lists live in IndexedDB (`tierlist-lists`) and images as Blobs in `tierlist-images`. Unreferenced images are garbage-collected on startup and after deleting a list. Everything works offline once covers are added.
- Export format: `{ format: "tierlist", version: 1, list, images: { imageId: dataURL } }`. Importing always creates a new list.

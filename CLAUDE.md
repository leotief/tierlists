# CLAUDE.md

Tier list maker. Vite + React 19 + TypeScript, a purely static site with no server: providers run in the browser and call their sources directly (CORS). Books come first. The goal is a public, multi-category site (movies, games later), so the provider layer must stay generic. README.md is a short guide for people using the site. Keep it user-facing, with no dev or architecture details.

## Commands

- `npm run dev`: app on http://localhost:5173
- `npm run typecheck`: `tsc -b`. There is no test suite, so run this after every change.
- `npm run build`: static site in `dist/` (`npm run preview` serves it locally)
- Spot-check search without a browser: a script that imports `src/providers/books.ts` and calls `booksProvider.search(q, 0)`, run with `node` (Node ≥ 22.18 strips the types). So provider code must not use TS-only runtime syntax (enums, namespaces, parameter properties), and its imports must include the `.ts` extension.

## Layout

- `src/providers/books.ts`: all book search logic (Open Library, plus Apple Books in the cover picker). It handles junk filtering, merging duplicate works, ranking, author mode, genre mode, abbreviations, other covers and the bundled index (instant results via `quick()`, chosen covers).
- `scripts/build-book-index.ts`: builds `public/data/books.json` from the data dumps in `.cache/book-index/` (`npm run build:index`). It imports the rules from `books.ts`, so rule changes apply to both. Bulk data must come from the dumps, never from looping over the API.
- `src/providers/types.ts`: the `Provider` interface and result types. A new category means a new provider registered in `providers/index.ts`. The UI needs no changes. Sources must allow CORS and need no secret key.
- `src/api/provider.ts`: what the UI calls.
- `src/store/`: IndexedDB persistence (lists + image blobs) and the list reducer. `src/components/`: UI.

## Rules

- **Search quality is the top priority.** Before saying a search change is done, spot-check it with one or two real queries through the API, then let the user verify in the app. Do not run test sweeps: Open Library blocks the machine.
- **Covers: one default cover per book, always from Open Library. Books in the bundled index (`public/data/books.json`, built by `scripts/build-book-index.ts` from Open Library's data dumps) show the cover chosen there. Other books show what openlibrary.org shows, minus scans and tie-ins.** For those, start from the matched edition's cover (`editions.cover_i`, requested with `lang=en`), never only the work's `cover_i`. `cleanPage()` then swaps out library scans (cover metadata `source_url` on archive.org), tiny or non-portrait covers and movie/TV tie-ins for the best clean edition (`cleanCover()` / `editionRanker()`). Every search path must go through `OL_FIELDS`, `toBooks()` and `cleanPage()`. Apple Books' cover is offered only in the cover picker (one Apple query per click; Apple allows ~20 requests a minute per visitor).
- **Open Library rate-limits**: bursts of requests to openlibrary.org get the machine's connections refused for a while. Keep edition-list fetches behind `limited()`, cache everything, and don't hammer it with test loops. `covers.openlibrary.org` is a separate host and is more tolerant.
- No hardcoded per-book fixes (title lists, abbreviation tables). Fix the general rule instead.
- Keep dependencies minimal. No server: everything must work as static files. Don't add UI features nobody asked for.
- Update README.md when behaviour described there changes.

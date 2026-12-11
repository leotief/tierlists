// Pixel checks for book covers, shared by the browser (cover picker) and the
// index build (scripts/build-book-index.ts). Both feed it a cover downscaled
// to CHECK_WIDTH pixels wide, as RGBA.
//
// - Framed: a photo of a physical copy on a table or white sheet, or a scan
//   with a margin: the outer lines are one plain colour (white, grey or black)
//   and then a straight edge (the book's) runs along most of the side. Covers
//   whose own design is plain at the edges have no such edge, so they pass.
// - Blank: a title page or a plain catalogue card, nearly all white with a
//   little dark text and no colour.

export const CHECK_WIDTH = 96;

/**
 * A cover's medium image, fetched without touching openlibrary.org where
 * possible: covers from id 8,000,000 on live in archive.org's cover zips
 * (where covers.openlibrary.org redirects anyway); older ones only on the
 * covers host, which doesn't rate-limit lookups by cover id. Both allow CORS.
 */
export function coverImageUrl(id: number): string {
  if (id < 8_000_000) return `https://covers.openlibrary.org/b/id/${id}-M.jpg`;
  const item = String(Math.floor(id / 1e6)).padStart(4, '0');
  const zip = String(Math.floor(id / 1e4) % 100).padStart(2, '0');
  return `https://archive.org/download/m_covers_${item}/m_covers_${item}_${zip}.zip/${String(id).padStart(10, '0')}-M.jpg`;
}

export interface Pixels {
  /** RGBA, row by row. */
  data: ArrayLike<number>;
  width: number;
  height: number;
}

export interface CoverFlaws {
  framed: boolean;
  blank: boolean;
}

/** Plain enough to be a background: little saturation. */
const plain = (r: number, g: number, b: number) => Math.max(r, g, b) - Math.min(r, g, b) < 40;
const near = (a: number[], b: number[], tol: number) => Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol && Math.abs(a[2] - b[2]) <= tol;

export function coverFlaws({ data, width: w, height: h }: Pixels): CoverFlaws {
  const px = (x: number, y: number) => {
    const i = (y * w + x) * 4;
    return [data[i], data[i + 1], data[i + 2]];
  };
  // Lines from each side inwards: line(i) is the i-th line from that side, sampled over its middle 80%.
  const line = (side: number, i: number): number[][] => {
    const out: number[][] = [];
    const len = side < 2 ? w : h;
    for (let k = Math.floor(len * 0.1); k < Math.ceil(len * 0.9); k++) {
      if (side === 0) out.push(px(k, i));
      else if (side === 1) out.push(px(k, h - 1 - i));
      else if (side === 2) out.push(px(i, k));
      else out.push(px(w - 1 - i, k));
    }
    return out;
  };
  const framedSide = (side: number) => {
    const depthMax = Math.floor((side < 2 ? h : w) * 0.2);
    const outer = line(side, 0);
    // The background: the outer line's middle pixel by brightness.
    const bg = [...outer].sort((a, b) => a[0] + a[1] + a[2] - (b[0] + b[1] + b[2]))[outer.length >> 1];
    if (!plain(bg[0], bg[1], bg[2])) return false;
    const lum = bg[0] + bg[1] + bg[2];
    // Backgrounds are lit unevenly (photos): light means any light grey, dark any near-black.
    const isBg = lum > 3 * 190 ? (p: number[]) => plain(p[0], p[1], p[2]) && p[0] + p[1] + p[2] > 3 * 190 : lum < 3 * 50 ? (p: number[]) => p[0] + p[1] + p[2] < 3 * 60 : (p: number[]) => near(p, bg, 30);
    const share = (ln: number[][]) => ln.filter(isBg).length / ln.length;
    let d = 0;
    while (d < depthMax && share(line(side, d)) >= 0.75) d++;
    if (d < 2 || d >= depthMax) return false;
    // A straight edge (the book's, maybe slightly rotated): within a few lines, most of the line is no longer background.
    for (let k = d; k < d + 4; k++) if (share(line(side, k)) <= 0.25) return true;
    return false;
  };
  const sides = [0, 1, 2, 3].map(framedSide);
  const framed = sides.filter(Boolean).length >= 3 || (sides[2] && sides[3]);

  let white = 0;
  let colour = 0;
  const n = w * h;
  for (let i = 0; i < n * 4; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const sat = Math.max(r, g, b) - Math.min(r, g, b);
    if (sat > 60) colour++;
    else if (r + g + b > 3 * 215 && sat < 30) white++;
  }
  // Title pages are ~97% white; minimalist white covers (a small picture, a coloured title) stay below 90%.
  const blank = white / n >= 0.93 && colour / n < 0.005;
  return { framed, blank };
}

/** A cover fit to be the default: neither framed nor blank. */
export const cleanPixels = (f: CoverFlaws | null) => !f || (!f.framed && !f.blank);

// Visual de-duplication of alternative covers: Open Library often has several
// scans of the same artwork. Each image is loaded with CORS (the cover hosts
// allow it, so the canvas isn't tainted) and fingerprinted (difference
// hash + tiny colour thumbnail); near-identical ones are dropped. Broken, tiny and blank images are
// dropped too.
import { useEffect, useState } from 'react';
import type { CoverOption } from '../api/provider';

interface Fingerprint {
  /** 64-bit difference hash (structure). */
  dhash: bigint;
  /** 6x9 RGB thumbnail (overall colour layout). */
  thumb: number[];
}

const cache = new Map<string, Promise<Fingerprint | null>>();

function fingerprint(url: string): Promise<Fingerprint | null> {
  let p = cache.get(url);
  if (!p) {
    p = (async () => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.src = url;
      try {
        await Promise.race([img.decode(), new Promise((_, rej) => setTimeout(rej, 10000))]);
      } catch {
        return null;
      }
      if (img.naturalWidth < 100 || img.naturalHeight < 140) return null;
      // Use the centre (trim 7% per side) so scan borders/crops don't matter.
      const mx = img.naturalWidth * 0.07;
      const my = img.naturalHeight * 0.07;
      const draw = (w: number, h: number) => {
        const c = new OffscreenCanvas(w, h);
        const ctx = c.getContext('2d', { willReadFrequently: true })!;
        ctx.drawImage(img, mx, my, img.naturalWidth - 2 * mx, img.naturalHeight - 2 * my, 0, 0, w, h);
        return ctx.getImageData(0, 0, w, h).data;
      };
      const d = draw(9, 8);
      const g: number[] = [];
      for (let i = 0; i < d.length; i += 4) g.push(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
      const mean = g.reduce((a, b) => a + b, 0) / g.length;
      const variance = g.reduce((a, b) => a + (b - mean) ** 2, 0) / g.length;
      if (variance < 20) return null; // blank / single-colour placeholder
      let dhash = 0n;
      for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) dhash = (dhash << 1n) | (g[y * 9 + x] > g[y * 9 + x + 1] ? 1n : 0n);
      const thumb = Array.from(draw(6, 9)).filter((_, i) => i % 4 !== 3);
      return { dhash, thumb };
    })();
    cache.set(url, p);
  }
  return p;
}

const hamming = (a: bigint, b: bigint) => {
  let x = a ^ b;
  let n = 0;
  while (x) {
    n += Number(x & 1n);
    x >>= 1n;
  }
  return n;
};
const colorDistance = (a: number[], b: number[]) => a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0) / a.length;

/** Tuned on real Open Library/iTunes editions: rescans of the same artwork
 *  score ~5–33 colour distance, different covers mostly 40+. */
const sameArtwork = (a: Fingerprint, b: Fingerprint) => colorDistance(a.thumb, b.thumb) <= 32 || hamming(a.dhash, b.dhash) <= 10;

/** Returns distinct, valid covers (null while still checking). */
export function useDistinctCovers(covers: CoverOption[] | null): CoverOption[] | null {
  const [out, setOut] = useState<CoverOption[] | null>(null);
  useEffect(() => {
    setOut(null);
    if (!covers) return;
    let alive = true;
    Promise.all(covers.map((c) => fingerprint(c.thumb ?? c.image))).then((prints) => {
      if (!alive) return;
      const kept: { c: CoverOption; f: Fingerprint }[] = [];
      covers.forEach((c, i) => {
        const f = prints[i];
        if (!f || kept.some((k) => sameArtwork(k.f, f))) return;
        kept.push({ c, f });
      });
      setOut(kept.map((k) => k.c));
    });
    return () => {
      alive = false;
    };
  }, [covers]);
  return out;
}

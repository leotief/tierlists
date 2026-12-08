// Small helpers for the providers: fetch with timeout, TTL cache, text
// normalisation and image-dimension sniffing (no dependencies).

export async function fetchWithTimeout(url: string, ms = 6000, init: RequestInit = {}): Promise<Response> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, {
      ...init,
      signal: ctrl.signal,
    });
  } finally {
    clearTimeout(t);
  }
}

export async function fetchJson<T>(url: string, ms = 6000): Promise<T> {
  const res = await fetchWithTimeout(url, ms, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  return (await res.json()) as T;
}

/** The browser's localStorage, or null (Node, private mode, storage disabled). */
function storage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

/** Bump when cached values change shape, so old saved caches are ignored (and deleted). */
const CACHE_VERSION = 2;

/**
 * Fingerprint of the search code and the bundled index, filled in by the
 * build (vite.config.ts). Caches of search results are saved under it, so a
 * rule change or a new index never shows results saved before it.
 */
const RULES_ID = '__RULES_ID__';

const CACHE_PREFIX = `tierlist:cache:v${CACHE_VERSION}:`;
const RULES_PREFIX = `${CACHE_PREFIX}rules-`;

/** Deletes caches saved under an older CACHE_VERSION or older rules. */
let swept = false;
function sweepOldCaches(s: Storage) {
  if (swept) return;
  swept = true;
  for (let i = s.length - 1; i >= 0; i--) {
    const k = s.key(i);
    if (!k?.startsWith('tierlist:cache:')) continue;
    if (!k.startsWith(CACHE_PREFIX) || (k.startsWith(RULES_PREFIX) && !k.startsWith(`${RULES_PREFIX}${RULES_ID}:`))) s.removeItem(k);
  }
}

/**
 * Search timings in the console: set localStorage "tierlist:debug" to "1" in
 * the browser, or DEBUG_SEARCH=1 for Node scripts.
 */
export const debug = (() => {
  try {
    const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
    return storage()?.getItem('tierlist:debug') === '1' || env?.DEBUG_SEARCH === '1';
  } catch {
    return false;
  }
})();

/** Logs how long `p` took (only with `debug` on). */
export function timed<T>(label: string, p: Promise<T>): Promise<T> {
  if (!debug) return p;
  const t = performance.now();
  p.then(
    () => console.log(`[search] ${label}: ${Math.round(performance.now() - t)}ms`),
    () => console.log(`[search] ${label}: failed after ${Math.round(performance.now() - t)}ms`),
  );
  return p;
}

/**
 * Tiny TTL cache with a size cap (oldest entries evicted first). With a
 * `persist` name, entries are also saved in localStorage, so they survive
 * reloads (values must be JSON). Values computed by the search rules (result
 * lists) pass `byRules`: they are saved only until the rules or the index change.
 */
export class TTLCache<V> {
  private map = new Map<string, { v: V; exp: number }>();
  private ttlMs: number;
  private max: number;
  private persistKey?: string;
  private saveTimer?: ReturnType<typeof setTimeout>;
  constructor(ttlMs: number, max = 500, persist?: string, byRules = false) {
    this.ttlMs = ttlMs;
    this.max = max;
    if (persist && storage()) {
      sweepOldCaches(storage()!);
      this.persistKey = (byRules ? `${RULES_PREFIX}${RULES_ID}:` : CACHE_PREFIX) + persist;
      try {
        const saved = JSON.parse(storage()!.getItem(this.persistKey) ?? '[]') as [string, { v: V; exp: number }][];
        const now = Date.now();
        for (const [k, e] of saved) if (e.exp > now) this.map.set(k, e);
      } catch {
        /* unreadable: start empty */
      }
    }
  }
  private save() {
    if (!this.persistKey || this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined;
      try {
        storage()?.setItem(this.persistKey!, JSON.stringify([...this.map]));
      } catch {
        /* storage full: keep the in-memory cache only */
      }
    }, 2000);
  }
  get(k: string): V | undefined {
    const e = this.map.get(k);
    if (!e) return undefined;
    if (e.exp < Date.now()) {
      this.map.delete(k);
      return undefined;
    }
    return e.v;
  }
  set(k: string, v: V, ttlMs = this.ttlMs) {
    if (this.map.size >= this.max) this.map.delete(this.map.keys().next().value as string);
    this.map.set(k, { v, exp: Date.now() + ttlMs });
    this.save();
  }
  private pending = new Map<string, Promise<V>>();
  /**
   * Memoise an async function call (caches the result, not failures; `ttlOf`
   * can shorten one entry's lifetime). Calls made while one is in flight share it.
   */
  wrap(k: string, fn: () => Promise<V>, ttlOf?: (v: V) => number | undefined): Promise<V> {
    const hit = this.get(k);
    if (hit !== undefined) return Promise.resolve(hit);
    const inFlight = this.pending.get(k);
    if (inFlight) return inFlight;
    const p = fn();
    this.pending.set(k, p);
    p.then((v) => this.set(k, v, ttlOf?.(v)))
      .catch(() => {})
      .finally(() => this.pending.delete(k));
    return p;
  }
}

/** Lowercase, strip accents/punctuation, collapse spaces. */
export function norm(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Normalised title key: drops leading article. */
export function titleKey(s: string): string {
  return norm(s).replace(/^(the|a|an) /, '');
}

export function tokens(s: string): string[] {
  return norm(s).split(' ').filter(Boolean);
}

/** Last name of the first author, normalised ("J.R.R. Tolkien" -> "tolkien"). */
export function authorKey(name: string | undefined): string {
  if (!name) return '';
  const first = name.split(/,|&| and /)[0];
  const t = tokens(first);
  return t[t.length - 1] ?? '';
}

export interface ImageInfo {
  width: number;
  height: number;
  bytes: number;
}

/** Read width/height from JPEG/PNG/GIF/WebP bytes. */
export function sniffSize(buf: Uint8Array): { width: number; height: number } | null {
  const b = buf;
  // PNG
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    const dv = new DataView(b.buffer, b.byteOffset);
    return { width: dv.getUint32(16), height: dv.getUint32(20) };
  }
  // GIF
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) {
    return { width: b[6] | (b[7] << 8), height: b[8] | (b[9] << 8) };
  }
  // WebP
  if (b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57 && b[9] === 0x45) {
    const chunk = String.fromCharCode(b[12], b[13], b[14], b[15]);
    if (chunk === 'VP8 ') return { width: (b[26] | (b[27] << 8)) & 0x3fff, height: (b[28] | (b[29] << 8)) & 0x3fff };
    if (chunk === 'VP8L') {
      const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
    if (chunk === 'VP8X') {
      return { width: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), height: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) };
    }
  }
  // JPEG: walk segments to the first SOFn marker
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) {
        i++;
        continue;
      }
      const m = b[i + 1];
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
        i += 2;
        continue;
      }
      const len = (b[i + 2] << 8) | b[i + 3];
      if ((m >= 0xc0 && m <= 0xc3) || (m >= 0xc5 && m <= 0xc7) || (m >= 0xc9 && m <= 0xcb) || (m >= 0xcd && m <= 0xcf)) {
        return { height: (b[i + 5] << 8) | b[i + 6], width: (b[i + 7] << 8) | b[i + 8] };
      }
      i += 2 + len;
    }
  }
  return null;
}

const infoCache = new TTLCache<ImageInfo | null>(1000 * 60 * 60 * 24, 3000, 'image-info');

/** Download an image and report its pixel size and byte size (cached). */
export function imageInfo(url: string, ms = 5000): Promise<ImageInfo | null> {
  return infoCache.wrap(url, async () => {
    try {
      const res = await fetchWithTimeout(url, ms);
      if (!res.ok) return null;
      const type = res.headers.get('content-type') ?? '';
      if (type && !type.startsWith('image/')) return null;
      const buf = new Uint8Array(await res.arrayBuffer());
      const size = sniffSize(buf);
      if (!size) return null;
      return { ...size, bytes: buf.length };
    } catch {
      return null;
    }
  });
}

/** Run async tasks with a concurrency limit, preserving order. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** Simple counting semaphore so we stay polite to the cover servers. */
export function limiter(max: number) {
  let active = 0;
  const queue: (() => void)[] = [];
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    if (active >= max) await new Promise<void>((r) => queue.push(r));
    active++;
    try {
      return await fn();
    } finally {
      active--;
      queue.shift()?.();
    }
  };
}

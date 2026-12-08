import { useEffect, useState } from 'react';
import type { CoverOption, ProviderClient } from '../api/provider';
import type { Item } from '../types';
import type { Action } from '../store/listReducer';
import { storeImageFromUrl, useImage } from '../store/images';
import { useDistinctCovers } from '../lib/distinctCovers';

/** How many other covers are shown (one row). */
const ALT_COLS = 5;

interface Props {
  item: Item;
  provider: ProviderClient;
  dispatch: (a: Action) => void;
  onClose: () => void;
  onError: (msg: string) => void;
}

/**
 * Opened by clicking a book on the list: pick another cover or remove it.
 * Closes with Escape or a click outside.
 */
export function ItemEditor({ item, provider, dispatch, onClose, onError }: Props) {
  const img = useImage(item.imageId);
  const altRef = item.source?.altRef;
  const [covers, setCovers] = useState<CoverOption[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const distinct = useDistinctCovers(covers);

  useEffect(() => {
    if (!altRef) return;
    setCovers(null);
    const ctrl = new AbortController();
    provider.alternatives(altRef, ctrl.signal).then(setCovers, () => {
      // An aborted request (closing, or React re-running the effect) is not "no covers".
      if (!ctrl.signal.aborted) setCovers([]);
    });
    return () => ctrl.abort();
  }, [altRef, provider]);

  const close = onClose;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  const pick = async (c: CoverOption) => {
    setBusy(c.image);
    try {
      const imageId = await storeImageFromUrl(c.image);
      dispatch({
        type: 'updateItem',
        id: item.id,
        patch: { imageId, source: { ...item.source!, url: c.image } },
      });
    } catch (e) {
      onError(`Could not load that cover: ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  };

  const shown = distinct?.slice(0, ALT_COLS);

  return (
    <div className="modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal book-modal" role="dialog" aria-label={item.title}>
        <button
          className="danger book-remove"
          onClick={() => {
            dispatch({ type: 'removeItem', id: item.id });
            onClose();
          }}
        >
          Remove
        </button>
        <div className="book">
          <div className="book-cover">{img && <img src={img.url} alt="" />}</div>
          <div className="book-info">
            <div className="book-title">{item.title}</div>
            {item.subtitle && <div className="book-author">{item.subtitle}</div>}

            {altRef && (
              <div className="book-alts-wrap">
                <div className="book-alts-label">Other covers</div>
                <div className="book-alts">
                  {shown
                    ? shown.map((c) => (
                        <button
                          key={c.image}
                          className={`alt ${item.source?.url === c.image ? 'active' : ''} ${busy === c.image ? 'busy' : ''}`}
                          disabled={!!busy}
                          title={c.label ? `Use this cover (${c.label})` : 'Use this cover'}
                          onClick={() => pick(c)}
                        >
                          <img src={c.thumb ?? c.image} alt="" />
                        </button>
                      ))
                    : Array.from({ length: ALT_COLS }, (_, i) => <div key={i} className="alt placeholder" />)}
                  {shown && !shown.length && <div className="status">No other covers found.</div>}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

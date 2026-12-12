import { forwardRef, type CSSProperties, type HTMLAttributes } from 'react';
import type { DisplaySettings, Item } from '../types';
import { useImage, type ImageEntry } from '../store/images';

export function slotSize(s: DisplaySettings, img?: { width: number; height: number }) {
  const h = s.size;
  const ratio = s.aspect === 'book' ? 2 / 3 : s.aspect === 'square' ? 1 : img && img.height ? img.width / img.height : 2 / 3;
  return { width: Math.max(8, Math.round(h * ratio)), height: h };
}

interface Props extends HTMLAttributes<HTMLDivElement> {
  item: Pick<Item, 'title' | 'imageId'>;
  settings: DisplaySettings;
  /** Override image (e.g. remote URL while dragging a search result). */
  imageOverride?: ImageEntry;
  dragging?: boolean;
  onRemove?: () => void;
}

/** One cover slot. No padding/border/margin: with gap 0 slots sit flush. */
export const ItemView = forwardRef<HTMLDivElement, Props>(function ItemView(
  { item, settings, imageOverride, dragging, onRemove, style, className = '', ...rest },
  ref,
) {
  const stored = useImage(item.imageId);
  const img = imageOverride ?? stored;
  const { width, height } = slotSize(settings, img);
  const fit = settings.aspect === 'original' ? 'fill' : settings.fit;
  return (
    <div
      ref={ref}
      className={`item ${dragging ? 'dragging' : ''} ${className}`}
      style={{ width, ...style } as CSSProperties}
      title={item.title}
      {...rest}
    >
      <div className="item-img" style={{ width, height }}>
        {img && <img src={img.url} alt={item.title} crossOrigin="anonymous" draggable={false} style={{ objectFit: fit }} />}
      </div>
      {settings.showTitles && <div className="item-title">{item.title}</div>}
      {onRemove && (
        <button
          className="item-remove no-export"
          title="Remove from list"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
        >
          <svg viewBox="0 0 10 10" width="8" height="8" aria-hidden="true">
            <path d="M1 1 9 9M9 1 1 9" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
        </button>
      )}
    </div>
  );
});

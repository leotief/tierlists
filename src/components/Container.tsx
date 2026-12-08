import { useDroppable } from '@dnd-kit/core';
import { SortableContext, rectSortingStrategy, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import type { CSSProperties, ReactNode } from 'react';
import type { DisplaySettings, TierListDoc } from '../types';
import { ItemView } from './ItemView';

interface SortableItemProps {
  id: string;
  doc: TierListDoc;
  container: string;
  ghost: boolean;
  onOpen: (id: string) => void;
  onRemove: (id: string) => void;
}

function SortableItem({ id, doc, container, ghost, onOpen, onRemove }: SortableItemProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id,
    data: { type: 'item', container },
  });
  const item = doc.items[id];
  if (!item) return null;
  return (
    <ItemView
      ref={setNodeRef}
      item={item}
      settings={doc.settings}
      dragging={isDragging || ghost}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      title={item.source?.altRef ? `${item.title}\nClick to change the cover or remove it` : `${item.title}\nClick to remove it`}
      onClick={() => onOpen(id)}
      onRemove={() => onRemove(id)}
      {...attributes}
      {...listeners}
    />
  );
}

interface Props {
  id: string; // container (tier) id
  doc: TierListDoc;
  itemIds: string[];
  /** A dragged search result's placeholder, shown faded like a dragged item. */
  ghost?: string;
  className?: string;
  empty?: ReactNode;
  onOpen: (id: string) => void;
  onRemove: (id: string) => void;
}

export function minHeight(s: DisplaySettings) {
  return s.size + 2 * s.gap + (s.showTitles ? 30 : 0);
}

/** A droppable, sortable row of items (a tier's item area). */
export function ItemContainer({ id, doc, itemIds, ghost, className = '', empty, onOpen, onRemove }: Props) {
  const { setNodeRef } = useDroppable({ id: `c:${id}`, data: { type: 'container', container: id } });
  const s = doc.settings;
  return (
    <SortableContext id={id} items={itemIds} strategy={rectSortingStrategy}>
      <div
        ref={setNodeRef}
        className={`items ${className}`}
        style={{ gap: s.gap, padding: s.gap, minHeight: minHeight(s) } as CSSProperties}
      >
        {itemIds.map((iid) => (
          <SortableItem key={iid} id={iid} doc={doc} container={id} ghost={iid === ghost} onOpen={onOpen} onRemove={onRemove} />
        ))}
        {!itemIds.length && empty}
      </div>
    </SortableContext>
  );
}

import { useDraggable, useDroppable } from '@dnd-kit/core';
import { useEffect, useRef } from 'react';
import { POOL } from '../store/listReducer';
import { useImage } from '../store/images';
import type { Item, TierListDoc } from '../types';

interface Props {
  doc: TierListDoc;
  onFiles: (files: File[]) => void;
  /** Move an upload to the end of the top tier. */
  /** Delete an upload for good. */
  onDelete: (id: string) => void;
}

/** An uploaded image waiting in the sidebar; dragged like an item on the board. */
function UploadCard({ item, onDelete }: { item: Item; onDelete: () => void }) {
  const { setNodeRef, listeners, attributes, isDragging } = useDraggable({ id: item.id, data: { type: 'item', container: POOL } });
  const img = useImage(item.imageId);
  return (
    <div className={`result ${isDragging ? 'dragging' : ''}`}>
      <div ref={setNodeRef} className="result-cover" {...listeners} {...attributes}>
        {img && <img src={img.url} alt="" draggable={false} className="loaded" />}
        <button
          className="item-remove"
          title="Delete"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onDelete();
          }}
        >
          <svg viewBox="0 0 10 10" width="8" height="8" aria-hidden="true">
            <path d="M1 1 9 9M9 1 1 9" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
        </button>
      </div>
    </div>
  );
}

/**
 * The sidebar's Upload view: your own images wait here until they are placed
 * on a tier, and come back here when removed from one.
 */
export function UploadPanel({ doc, onFiles, onDelete }: Props) {
  const fileInput = useRef<HTMLInputElement>(null);
  const { setNodeRef } = useDroppable({ id: `c:${POOL}`, data: { type: 'container', container: POOL } });
  const pool = (doc.pool ?? []).filter((id) => doc.items[id]);

  // Ctrl/Cmd+V anywhere while this view is open adds pasted images (not when typing in a field).
  const onFilesRef = useRef(onFiles);
  onFilesRef.current = onFiles;
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest('input, textarea, [contenteditable="true"]')) return;
      const files = Array.from(e.clipboardData?.files ?? []).filter((f) => f.type.startsWith('image/'));
      if (!files.length) return;
      e.preventDefault();
      onFilesRef.current(files);
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, []);

  return (
    <div ref={setNodeRef} className="upload-panel">
      <input
        ref={fileInput}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(e) => {
          onFiles(Array.from(e.target.files ?? []));
          e.target.value = '';
        }}
      />
      <div className="upload-bar">
        <button className="primary" onClick={() => fileInput.current?.click()}>
          Browse files
        </button>
      </div>
      {pool.length ? (
        <div className="sidebar-body">
          <div className="results">
            {pool.map((id) => (
              <UploadCard key={id} item={doc.items[id]} onDelete={() => onDelete(id)} />
            ))}
          </div>
        </div>
      ) : (
        <div className="upload-empty">Drag and drop or paste (Ctrl+V) images here</div>
      )}
    </div>
  );
}

import { useEffect, useRef, useState } from 'react';

interface Props {
  value: string;
  onChange: (v: string) => void;
  className?: string;
  placeholder?: string;
  /** Increment to programmatically start editing. */
  editSignal?: number;
}

/** Text that turns into an input on click. Renders as plain text otherwise
 *  (so PNG export shows real text, not form controls). */
export function EditableText({ value, onChange, className = '', placeholder = 'Untitled', editSignal }: Props) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const first = useRef(true);

  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (editSignal) {
      setDraft(value);
      setEditing(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editSignal]);

  const commit = () => {
    setEditing(false);
    const v = draft.trim();
    if (v && v !== value) onChange(v);
  };

  if (editing) {
    return (
      <input
        className={`editable editing ${className}`}
        value={draft}
        autoFocus
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onPointerDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit();
          if (e.key === 'Escape') setEditing(false);
          e.stopPropagation();
        }}
      />
    );
  }
  return (
    <span
      className={`editable ${className}`}
      title="Click to edit"
      onClick={() => {
        setDraft(value);
        setEditing(true);
      }}
    >
      {value || placeholder}
    </span>
  );
}

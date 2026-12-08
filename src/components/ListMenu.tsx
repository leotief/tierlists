import { useState } from 'react';
import type { ListMeta } from '../store/useLists';

interface Props {
  currentId: string;
  lists: ListMeta[];
  onSwitch: (id: string) => void;
  onNew: () => void;
  onRename: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}

import { Popover } from './Popover';

export function ListMenu({ currentId, lists, onSwitch, onNew, onRename, onDuplicate, onDelete }: Props) {
  const [open, setOpen] = useState(false);
  const act = (fn: () => void) => () => {
    setOpen(false);
    fn();
  };
  return (
    <div className="anchor">
      <button onClick={() => setOpen((o) => !o)} title="Your lists">
        Lists ▾
      </button>
      <Popover open={open} onClose={() => setOpen(false)} className="list-menu">
        <div className="pop-label">Your lists</div>
        <div className="list-items">
          {lists.map((l) => (
            <button key={l.id} className={`list-item ${l.id === currentId ? 'active' : ''}`} onClick={act(() => onSwitch(l.id))}>
              <span>{l.title}</span>
              <small>{new Date(l.updatedAt).toLocaleDateString()}</small>
            </button>
          ))}
        </div>
        <div className="pop-sep" />
        <button className="menu-action" onClick={act(onNew)}>New list</button>
        <button className="menu-action" onClick={act(onRename)}>Rename</button>
        <button className="menu-action" onClick={act(onDuplicate)}>Duplicate</button>
        <button className="menu-action danger" onClick={act(onDelete)}>Delete…</button>
      </Popover>
    </div>
  );
}

import { useState } from 'react';
import type { AspectMode, DisplaySettings, FitMode } from '../types';
import { Popover } from './Popover';

interface Props {
  settings: DisplaySettings;
  onChange: (patch: Partial<DisplaySettings>) => void;
}

function Segmented<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="segmented">
      {options.map(([v, label]) => (
        <button key={v} className={v === value ? 'active' : ''} onClick={() => onChange(v)}>
          {label}
        </button>
      ))}
    </div>
  );
}

export function DisplayMenu({ settings: s, onChange }: Props) {
  const [open, setOpen] = useState(false);
  return (
    <div className="anchor">
      <button onClick={() => setOpen((o) => !o)}>Display ▾</button>
      <Popover open={open} onClose={() => setOpen(false)} align="right" className="display-menu">
        <div className="pop-label">Slot shape</div>
        <Segmented<AspectMode>
          value={s.aspect}
          onChange={(aspect) => onChange({ aspect })}
          options={[
            ['book', 'Book 2:3'],
            ['square', 'Square'],
            ['original', 'Original'],
          ]}
        />
        <div className="pop-label">Image fit</div>
        <Segmented<FitMode>
          value={s.aspect === 'original' ? 'fill' : s.fit}
          onChange={(fit) => onChange({ fit })}
          options={[
            ['cover', 'Fill (crop)'],
            ['contain', 'Fit whole'],
            ['fill', 'Stretch'],
          ]}
        />
        {s.aspect === 'original' && <div className="pop-note">Original ratio always shows the whole image.</div>}
        <div className="pop-label">
          Gap <span className="val">{s.gap}px</span>
        </div>
        <input type="range" min={0} max={24} step={1} value={s.gap} onChange={(e) => onChange({ gap: +e.target.value })} />
        <div className="pop-label">
          Size <span className="val">{s.size}px</span>
        </div>
        <input type="range" min={56} max={260} step={4} value={s.size} onChange={(e) => onChange({ size: +e.target.value })} />
        <div className="pop-label">
          Tier name size <span className="val">{s.tierFont}px</span>
        </div>
        <input type="range" min={10} max={36} step={1} value={s.tierFont} onChange={(e) => onChange({ tierFont: +e.target.value })} />
        <label className="check">
          <input type="checkbox" checked={s.showTitles} onChange={(e) => onChange({ showTitles: e.target.checked })} />
          Show titles under covers
        </label>
      </Popover>
    </div>
  );
}

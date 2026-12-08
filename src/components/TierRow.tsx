import { useState } from 'react';
import type { Tier, TierListDoc } from '../types';
import type { Action } from '../store/listReducer';
import { PRESET_COLORS, textOn } from '../lib/defaults';
import { EditableText } from './EditableText';
import { Popover } from './Popover';
import { ItemContainer, minHeight } from './Container';

interface Props {
  tier: Tier;
  index: number;
  count: number;
  doc: TierListDoc;
  dispatch: (a: Action) => void;
  /** A dragged search result's placeholder, shown faded. */
  ghost?: string;
  onOpen: (id: string) => void;
  onRemove: (id: string) => void;
}

export function TierRow({ tier, index, count, doc, dispatch, ghost, onOpen, onRemove }: Props) {
  const [menu, setMenu] = useState(false);
  const fg = textOn(tier.color);
  const update = (patch: Partial<Pick<Tier, 'name' | 'color'>>) => dispatch({ type: 'updateTier', id: tier.id, patch });

  return (
    <div className="tier">
      <div
        className="tier-label"
        style={{
          background: tier.color,
          color: fg,
          minHeight: minHeight(doc.settings),
          fontSize: doc.settings.tierFont,
          // Wider label for bigger text so names don't wrap letter by letter.
          width: Math.max(128, Math.round(doc.settings.tierFont * 7.5)),
        }}
      >
        <EditableText value={tier.name} onChange={(name) => update({ name })} className="tier-name" />
        <div className="tier-menu-anchor no-export">
          <button className="tier-gear" style={{ color: fg }} title="Tier settings" onClick={() => setMenu((m) => !m)}>
            ⋯
          </button>
          <Popover open={menu} onClose={() => setMenu(false)} className="tier-popover">
            <div className="pop-label">Color</div>
            <div className="swatches">
              {PRESET_COLORS.map((c) => (
                <button
                  key={c}
                  className={`swatch ${c === tier.color ? 'active' : ''}`}
                  style={{ background: c }}
                  onClick={() => update({ color: c })}
                  aria-label={c}
                />
              ))}
              <label className="swatch custom" title="Custom color">
                <input type="color" value={tier.color} onChange={(e) => update({ color: e.target.value })} />
              </label>
            </div>
            <div className="pop-row">
              <button disabled={index === 0} onClick={() => dispatch({ type: 'moveTier', id: tier.id, delta: -1 })}>
                ↑ Move up
              </button>
              <button disabled={index === count - 1} onClick={() => dispatch({ type: 'moveTier', id: tier.id, delta: 1 })}>
                ↓ Move down
              </button>
            </div>
            <button
              className="danger full"
              onClick={() => {
                if (!tier.itemIds.length || confirm(`Delete tier “${tier.name}” and the ${tier.itemIds.length} item(s) in it?`)) {
                  dispatch({ type: 'deleteTier', id: tier.id });
                }
              }}
            >
              Delete tier
            </button>
          </Popover>
        </div>
      </div>
      <ItemContainer id={tier.id} doc={doc} itemIds={tier.itemIds} ghost={ghost} onOpen={onOpen} onRemove={onRemove} />
    </div>
  );
}

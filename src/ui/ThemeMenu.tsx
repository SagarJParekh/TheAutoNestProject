import { useEffect, useRef, useState } from 'react';
import { Icon } from './icons';
import { Segmented } from './controls';
import { useStore } from '../state/store';
import { setAppearance } from '../state/actions';
import { BACKGROUNDS, TEXT_SIZES } from '../state/theme';

/** Toolbar button with a popover: interface theme and viewport background. */
export function ThemeMenu() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const a = useStore((s) => s.appearance);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', esc);
    };
  }, [open]);
  return (
    <div className="theme-menu" ref={ref}>
      <button className={`tb ${open ? 'active' : ''}`} title="Appearance: text size, theme and background" onClick={() => setOpen(!open)}>
        {Icon.theme}
        <span>Display</span>
      </button>
      {open && (
        <div className="theme-pop" role="dialog" aria-label="Appearance">
          <h4>Text size</h4>
          <Segmented value={a.textSize} onChange={(textSize) => setAppearance({ textSize })} options={TEXT_SIZES.map((t) => ({ value: t.value, label: t.label }))} />
          <h4>Interface</h4>
          <Segmented
            value={a.ui}
            onChange={(ui) => {
              // the view follows the interface while it is on the matching default (paper with light, ink with dark)
              const follows = a.background === (a.ui === 'light' ? 'paper' : 'ink');
              setAppearance(follows ? { ui, background: ui === 'light' ? 'paper' : 'ink' } : { ui });
            }}
            options={[
              { value: 'light', label: 'Paper (light)' },
              { value: 'dark', label: 'Ink (dark)' },
            ]}
          />
          <h4>Viewport background</h4>
          <div className="bg-swatches">
            {BACKGROUNDS.map((b) => (
              <button
                key={b.id}
                className={`bg-swatch ${a.background === b.id ? 'active' : ''}`}
                style={{ background: b.css }}
                title={b.label}
                aria-label={b.label}
                onClick={() => setAppearance({ background: b.id })}
              />
            ))}
          </div>
          <label className={`bg-custom ${a.background === 'custom' ? 'active' : ''}`}>
            <input type="color" value={a.custom} onChange={(e) => setAppearance({ background: 'custom', custom: e.target.value })} />
            Custom colour
          </label>
          <h4>Selected parts</h4>
          <label className="bg-custom active">
            <input type="color" value={a.selection} onChange={(e) => setAppearance({ selection: e.target.value })} />
            Selection colour
          </label>
        </div>
      )}
    </div>
  );
}

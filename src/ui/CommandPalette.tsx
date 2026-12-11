import { useEffect, useMemo, useRef, useState } from 'react';
import { getState, notify, setState, useStore } from '../state/store';
import { setWorkspace } from '../state/buildActions';
import { currentKeys } from './keymap';

/** Groups of Mesh prep functions: run from Build generation, they go back to Mesh prep first. */
const PREP_GROUPS = new Set(['Transform', 'Tools', 'Repair', 'Measure', 'Boolean', 'Cut']);
import { buildCommands, searchCommands, type Command } from './commands';

/**
 * Every button on screen (tool rows, tabs, panel buttons) as a command too, so
 * any icon can be found by typing its name or what its tooltip says.
 */
function screenCommands(known: Command[]): Command[] {
  const seen = new Set(known.map((c) => c.label.toLowerCase()));
  const out: Command[] = [];
  const els = document.querySelectorAll<HTMLElement>('button, [role="tab"]');
  els.forEach((el, n) => {
    if (el.closest('.palette') || !el.offsetParent) return;
    const off = (el as HTMLButtonElement).disabled;
    const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
    const title = (el.getAttribute('aria-label') ?? el.getAttribute('title') ?? '').replace(/\s+/g, ' ').trim();
    // a short title is a name ("Drop to bed (B)"), a long one a description: then the text is the name
    let label = text.length >= 2 && !/^[\d\s.,%°+-]+$/.test(text) ? text : title;
    if (!label || label.length < 2) return;
    if (title && text.length >= 2 && title.length <= 40 && !title.toLowerCase().includes(text.toLowerCase())) label = `${text}: ${title}`;
    label = label.length > 90 ? `${label.slice(0, 88)}…` : label;
    const key = label.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    const section = el.closest('.section')?.querySelector('h3')?.textContent?.trim();
    const group = section ? section.slice(0, 14) : el.closest('.panel') ? 'Panel' : 'Toolbar';
    out.push({
      id: `screen-${n}`,
      label: off ? `${label} (not available now)` : label,
      group,
      keywords: `${title} ${text} on screen`.toLowerCase(),
      run: () => {
        // the same button (or, if it was drawn again meanwhile, one with the same name)
        const target = el.isConnected ? el : Array.from(document.querySelectorAll<HTMLElement>('button, [role="tab"]')).find((b) => (b.textContent ?? '').trim() === text && (b.getAttribute('title') ?? '') === (el.getAttribute('title') ?? ''));
        if (target && (target as HTMLButtonElement).disabled) notify('info', `${label}: not available now (select parts first, or open the tab it belongs to)`);
        else target?.click();
      },
    });
  });
  return out;
}

export function CommandPalette() {
  const open = useStore((s) => s.showSearch);
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  // the fixed list plus whatever buttons are on screen when the search opens
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const all = useMemo(() => {
    const fixed = buildCommands().map((c) =>
      PREP_GROUPS.has(c.group) && c.id !== 'supports'
        ? { ...c, run: () => { if (getState().workspace === 'build') setWorkspace('prep'); setTimeout(c.run, 0); } }
        : c,
    );
    if (!open) return fixed;
    const screen = screenCommands(fixed);
    // in Build generation its own buttons come first
    return getState().workspace === 'build' ? [...screen, ...fixed] : [...fixed, ...screen];
  }, [open]);
  const results = useMemo(() => searchCommands(all, q).slice(0, 60), [all, q]);
  useEffect(() => {
    if (open) {
      setQ('');
      setActive(0);
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [open]);
  useEffect(() => setActive(0), [q]);
  useEffect(() => {
    document.querySelector('.palette-item.active')?.scrollIntoView({ block: 'nearest' });
  }, [active]);
  if (!open) return null;
  const close = () => setState({ showSearch: false });
  const run = (i: number) => {
    const c = results[i];
    if (!c) return;
    close();
    setTimeout(c.run, 0);
  };
  return (
    <div className="modal-backdrop palette-backdrop" onMouseDown={close}>
      <div className="palette" role="dialog" aria-label="Search functions" onMouseDown={(e) => e.stopPropagation()}>
        <input
          ref={inputRef}
          className="palette-input"
          placeholder="Type a command… (e.g. holes, mirror, supports, nest, drop, export cls)"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActive((a) => Math.min(results.length - 1, a + 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((a) => Math.max(0, a - 1));
            } else if (e.key === 'Enter') run(active);
            else if (e.key === 'Escape') close();
          }}
        />
        <ul className="palette-list" role="listbox">
          {results.length === 0 && <li className="palette-empty">No matching functions</li>}
          {results.map((c, i) => (
            <li
              key={c.id}
              role="option"
              aria-selected={i === active}
              className={`palette-item ${i === active ? 'active' : ''}`}
              onMouseEnter={() => setActive(i)}
              onClick={() => run(i)}
            >
              <span className="palette-group">{c.group}</span>
              <span className="palette-label">{c.label}</span>
              {c.shortcut && currentKeys(c.shortcut) && <kbd>{currentKeys(c.shortcut)}</kbd>}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

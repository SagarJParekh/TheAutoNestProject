import { useState } from 'react';

/** Widths of the left and right panels (px), remembered between sessions; null = the standard width. */
export type PanelWidths = { left: number | null; right: number | null };

const KEY = 'autonest.panelWidths';
export const PANEL_MIN = 180;
const maxWidth = () => Math.max(PANEL_MIN + 40, Math.min(900, Math.round(window.innerWidth * 0.45)));

export function loadPanelWidths(): PanelWidths {
  try {
    const w = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    const ok = (v: unknown) => (typeof v === 'number' && v >= PANEL_MIN ? v : null);
    return { left: ok(w.left), right: ok(w.right) };
  } catch {
    return { left: null, right: null };
  }
}

function savePanelWidths(w: PanelWidths) {
  try {
    localStorage.setItem(KEY, JSON.stringify(w));
  } catch {
    /* not remembered */
  }
}

/**
 * The edge between a side panel and the view: drag it to make the panel wider
 * or narrower (double-click: back to the standard width). While dragging only
 * the layout's CSS variable changes; the width is kept when the drag ends.
 */
export function PanelResizer({ side, widths, onChange }: { side: 'left' | 'right'; widths: PanelWidths; onChange: (w: PanelWidths) => void }) {
  const [active, setActive] = useState(false);
  const cssVar = side === 'left' ? '--lw' : '--rw';
  return (
    <div
      className={`col-resizer ${side} ${active ? 'active' : ''}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize the ${side} panel`}
      title={`Drag to resize the ${side} panel · double-click: standard width`}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const app = (e.currentTarget.closest('.app') as HTMLElement | null) ?? document.documentElement;
        const panel = app.querySelector(`.panel.${side}`) as HTMLElement | null;
        const start = panel?.getBoundingClientRect().width ?? (side === 'left' ? 260 : 320);
        const x0 = e.clientX;
        const el = e.currentTarget;
        el.setPointerCapture(e.pointerId);
        setActive(true);
        let w = start;
        let frame = 0;
        const move = (ev: PointerEvent) => {
          const dx = ev.clientX - x0;
          w = Math.round(Math.min(maxWidth(), Math.max(PANEL_MIN, side === 'left' ? start + dx : start - dx)));
          app.style.setProperty(cssVar, `${w}px`);
          // the 3D view follows the new size
          if (!frame) frame = requestAnimationFrame(() => ((frame = 0), window.dispatchEvent(new Event('resize'))));
        };
        const up = () => {
          el.removeEventListener('pointermove', move);
          el.removeEventListener('pointerup', up);
          el.removeEventListener('pointercancel', up);
          setActive(false);
          const next = { ...widths, [side]: w };
          savePanelWidths(next);
          onChange(next);
          requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
        };
        el.addEventListener('pointermove', move);
        el.addEventListener('pointerup', up);
        el.addEventListener('pointercancel', up);
      }}
      onDoubleClick={() => {
        const next = { ...widths, [side]: null };
        savePanelWidths(next);
        onChange(next);
        requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
      }}
    />
  );
}

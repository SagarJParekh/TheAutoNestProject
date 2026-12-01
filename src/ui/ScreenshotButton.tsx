import { useState } from 'react';
import { Icon } from './icons';
import { getState, notify } from '../state/store';
import { pickSaveTarget, writeSaveTarget } from '../state/save';
import { viewerApi } from '../viewer/api';

/** File name for a picture of the view: the selected (or only) part's name and the time. */
function shotName(): string {
  const s = getState();
  const part = s.parts.find((p) => s.selection.includes(p.id)) ?? (s.parts.length === 1 ? s.parts[0] : undefined);
  const base = (part?.name ?? (s.workspace === 'build' ? 'build' : 'view')).replace(/[^\w.-]+/g, '_').slice(0, 60);
  const d = new Date();
  const p2 = (n: number) => String(n).padStart(2, '0');
  return `${base}_${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}.png`;
}

/** Save a PNG picture of the viewport (Shift: with a transparent background). */
export async function saveScreenshot(transparent = false) {
  const viewer = viewerApi.current?.viewer;
  if (!viewer) return;
  const name = shotName();
  // where it goes is asked straight away (a file picker must follow the click)
  const target = await pickSaveTarget(name);
  if (!target) return;
  try {
    const blob = await viewer.capture({ transparent, scale: 2 });
    const where = await writeSaveTarget(target, blob, 'image/png');
    notify('success', `Screenshot saved: ${where}${transparent ? ' (transparent background)' : ''}`);
  } catch (e) {
    notify('error', `Could not save the screenshot: ${(e as Error).message}`);
  }
}

/** Camera button at the bottom right of the viewport. */
export function ScreenshotButton() {
  const [busy, setBusy] = useState(false);
  return (
    <button
      className="view-shot"
      disabled={busy}
      title="Save a screenshot of the view (PNG, twice the screen resolution). Shift+click: transparent background"
      aria-label="Save a screenshot of the view"
      onClick={async (e) => {
        setBusy(true);
        try {
          await saveScreenshot(e.shiftKey);
        } finally {
          setBusy(false);
        }
      }}
    >
      {Icon.camera}
    </button>
  );
}

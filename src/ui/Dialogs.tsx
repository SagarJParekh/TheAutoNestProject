import { useEffect, useRef, useState } from 'react';
import { canPickFolder, canPickLocation, chooseFolder, noPickReason, folderName, savedFolder, saveFile, saveMode, setSaveMode } from '../state/save';
import type { SaveMode } from '../state/save';
import { Icon } from './icons';
import { NumberField, Row, Segmented } from './controls';
import { setState, useStore } from '../state/store';
import { exportParts } from '../state/actions';
import { hoverHelpOn, setHoverHelp } from './HoverHelp';
import { KEY_ACTIONS, anyCustom, comboOf, exportKeys, importKeys, isCustom, keysOf, resetKey, setKey, useKeys } from './keymap';

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal" role="dialog" aria-label={title} onMouseDown={(e) => e.stopPropagation()}>
        <header>
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            {Icon.close}
          </button>
        </header>
        {children}
      </div>
    </div>
  );
}

type QualityPreset = 'original' | 'high' | 'medium' | 'low' | 'draft' | 'custom';
const QUALITY: Record<Exclude<QualityPreset, 'custom'>, number> = { original: 1, high: 0.75, medium: 0.5, low: 0.25, draft: 0.1 };

function fmtBytes(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1e3))} KB`;
}

/** Where exported files go: ask each time, a remembered folder, or Downloads. */
export function SaveLocationRow({ separate = false }: { separate?: boolean } = {}) {
  const [mode, setMode] = useState<SaveMode>(saveMode());
  const [folder, setFolder] = useState<string | null>(folderName());
  useEffect(() => {
    savedFolder().then((h) => setFolder(h?.name ?? null));
  }, []);
  if (!canPickLocation && !canPickFolder)
    return (
      <p className="muted small" data-save-note>
        {noPickReason === 'insecure'
          ? 'This page cannot ask where to save: it is opened over plain http, and browsers only allow the “save as” window on https links (or localhost). Open the https link in Chrome or Edge to be asked for the folder and file name on every export. Until then '
          : 'This browser does not let the page ask where to save: use Chrome or Edge to be asked for the folder and file name on every export. Here '}
        files go to the browser's Downloads folder; turning on “Ask where to save each file” in the browser's download settings makes the browser ask instead.
      </p>
    );
  const options: { value: SaveMode; label: string }[] = [
    ...(canPickLocation ? [{ value: 'ask' as const, label: 'Ask where' }] : []),
    ...(canPickFolder ? [{ value: 'folder' as const, label: folder ? `Folder: ${folder}` : 'A folder…' }] : []),
    { value: 'downloads', label: 'Downloads' },
  ];
  const pick = async () => {
    const name = await chooseFolder();
    if (name) {
      setFolder(name);
      setMode('folder');
    }
  };
  return (
    <>
      <Row label="Save to">
        <Segmented
          value={mode}
          onChange={async (m) => {
            if (m === 'folder' && !folder) return pick();
            setSaveMode(m);
            setMode(m);
          }}
          options={options}
        />
      </Row>
      {canPickFolder && (
        <Row>
          <button className="mini" onClick={pick} title="Choose the folder exports are saved into">
            {folder ? 'Change folder…' : 'Choose folder…'}
          </button>
          <span className="muted small">
            {mode === 'ask' ? (separate ? 'You pick the folder for the files when you press Export.' : 'You pick the folder and file name for every export.') : mode === 'folder' ? `Saved straight into “${folder}”.` : 'Saved to the browser’s Downloads folder.'}
          </span>
        </Row>
      )}
    </>
  );
}

export function ExportDialog() {
  const open = useStore((s) => s.showExport);
  const selection = useStore((s) => s.selection);
  const parts = useStore((s) => s.parts);
  const selCount = selection.length;
  const total = parts.length;
  const [format, setFormat] = useState<'stl' | '3mf' | 'obj' | 'slc' | 'step'>('stl');
  // parts that came from STEP files are exported as STEP by default
  const fromStep = parts.some((p) => /\.(step|stp)$/i.test(p.source ?? ''));
  const [formatSet, setFormatSet] = useState(false);
  useEffect(() => {
    if (open && !formatSet) setFormat(fromStep ? 'step' : 'stl');
  }, [open, fromStep, formatSet]);
  const [scope, setScope] = useState<'selected' | 'all'>('selected');
  const [output, setOutput] = useState<'one' | 'separate' | 'zip'>('one');
  const [layer, setLayer] = useState(0.05);
  const [preset, setPreset] = useState<QualityPreset>('original');
  const [custom, setCustom] = useState(50);
  const [stlAscii, setStlAscii] = useState(false);
  const [decimals, setDecimals] = useState<'full' | '4' | '3' | '2'>('full');
  if (!open) return null;
  const effScope = selCount === 0 ? 'all' : scope;
  const chosen = effScope === 'all' ? parts : parts.filter((p) => selection.includes(p.id));
  const n = chosen.length;
  const tris = chosen.reduce((sum, p) => sum + p.mesh.indices.length / 3, 0);
  const verts = chosen.reduce((sum, p) => sum + p.mesh.positions.length / 3, 0);
  const ratio = preset === 'custom' ? Math.min(100, Math.max(1, custom)) / 100 : QUALITY[preset];
  const outTris = Math.round(tris * ratio);
  const outVerts = Math.round(verts * ratio);
  const slc = format === 'slc';
  const text = !slc && format !== 'step' && (format !== 'stl' || stlAscii);
  const dec = decimals === 'full' ? undefined : Number(decimals);
  const numLen = dec === undefined ? 11 : dec + 5;
  const size =
    format === 'stl'
      ? stlAscii
        ? outTris * (3 * (3 * numLen + 12) + 110)
        : 84 + outTris * 50
      : format === 'obj'
        ? outVerts * (3 * numLen + 4) + outTris * 24
        : (outVerts * (3 * numLen + 22) + outTris * 40) * 0.3; // 3MF is zipped
  const close = () => setState({ showExport: false });
  return (
    <Modal title="Export" onClose={close}>
      <div className="modal-body">
        <Row label="Format">
          <Segmented
            value={format}
            onChange={(f) => (setFormat(f), setFormatSet(true))}
            options={[
              { value: 'step', label: 'STEP', title: 'CAD solid (faceted): flat areas as single faces, curved areas as facets; opens in any CAD program' },
              { value: 'stl', label: 'STL' },
              { value: '3mf', label: '3MF' },
              { value: 'obj', label: 'OBJ' },
              { value: 'slc', label: 'SLC', title: 'Slice contours for SLA / DLP printers' },
            ]}
          />
        </Row>
        {slc && (
          <Row label="Layer thickness">
            <NumberField value={layer} min={0.005} step={0.005} precision={3} suffix="mm" title="Height of each slice (layer) in the SLC file" onChange={(v) => setLayer(Math.max(0.005, v))} />
          </Row>
        )}
        {format === 'stl' && (
          <Row label="STL encoding">
            <Segmented
              value={stlAscii ? 'ascii' : 'binary'}
              onChange={(v) => setStlAscii(v === 'ascii')}
              options={[
                { value: 'binary', label: 'Binary' },
                { value: 'ascii', label: 'ASCII' },
              ]}
            />
          </Row>
        )}
        <Row label="Parts">
          <Segmented
            value={effScope}
            onChange={setScope}
            options={[
              { value: 'selected', label: `Selected (${selCount})` },
              { value: 'all', label: `All (${total})` },
            ]}
          />
        </Row>
        {!slc && <Row label="Quality">
          <Segmented
            value={preset}
            onChange={setPreset}
            options={[
              { value: 'original', label: 'Original' },
              { value: 'high', label: 'High' },
              { value: 'medium', label: 'Medium' },
              { value: 'low', label: 'Low' },
              { value: 'draft', label: 'Draft' },
              { value: 'custom', label: 'Custom' },
            ]}
          />
        </Row>}
        {!slc && preset === 'custom' && (
          <Row label="Keep triangles">
            <NumberField value={custom} min={1} max={100} step={5} precision={0} suffix="%" onChange={(v) => setCustom(Math.round(v))} />
          </Row>
        )}
        {text && (
          <Row label="Coordinates">
            <Segmented
              value={decimals}
              onChange={setDecimals}
              options={[
                { value: 'full', label: 'Full' },
                { value: '4', label: '0.0001 mm' },
                { value: '3', label: '0.001 mm' },
                { value: '2', label: '0.01 mm' },
              ]}
            />
          </Row>
        )}
        <Row label="Output">
          <Segmented
            value={output}
            onChange={setOutput}
            options={[
              { value: 'one', label: 'One file', title: 'All parts in one file' },
              { value: 'separate', label: 'Separate files', title: 'Every part as its own file, saved into a folder' },
              { value: 'zip', label: 'ZIP', title: 'Every part as its own file, packed in a ZIP' },
            ]}
          />
        </Row>
        {output === 'separate' && (
          <p className="muted small">
            {canPickFolder
              ? `Every part is saved as its own file (part name${slc ? '.slc' : `.${format}`}) into a folder.`
              : 'Every part is saved as its own file; this browser puts them in Downloads (it may ask once to allow several downloads).'}
          </p>
        )}
        <SaveLocationRow separate={output === 'separate'} />
        {!slc && <p className="muted small export-estimate">
          {ratio < 1
            ? `${Math.round(tris).toLocaleString()} → about ${outTris.toLocaleString()} triangles (${Math.round(ratio * 100)}%).`
            : `${Math.round(tris).toLocaleString()} triangles, unchanged.`}{' '}
          Estimated size ≈ {fmtBytes(size)}.
        </p>}
        <p className="muted small">
          {ratio < 1 ? 'Triangles are reduced with quadric edge collapse: flat areas lose detail first, edges, borders and the overall shape are kept. ' : ''}
          Transforms are baked in. Repaired parts are saved as name_repaired.{' '}
          {slc ? `SLC: the parts are sliced every ${layer} mm into closed contours (outer outlines counter-clockwise, holes clockwise)${output === 'one' && n > 1 ? ', all parts together in one file' : ''}.` : ''}
          {format === 'stl' && output === 'one' && n > 1 ? 'All parts are merged into one STL.' : ''}
          {format !== 'stl' && !slc && output === 'one' && n > 1 ? 'Parts are kept as separate objects in one file.' : ''}
        </p>
      </div>
      <footer className="modal-foot">
        <button className="btn" onClick={close}>
          Cancel
        </button>
        <button
          className="btn primary"
          disabled={n === 0}
          onClick={() => {
            close();
            exportParts(format, effScope, output, { quality: ratio, stlAscii: format === 'stl' && stlAscii, decimals: text ? dec : undefined, layer });
          }}
        >
          Export {n} part{n === 1 ? '' : 's'}{output === 'separate' && n > 1 ? ` (${n} files)` : ''}
        </button>
      </footer>
    </Modal>
  );
}

/** mouse actions and keys with a fixed meaning (the other shortcuts can be changed, see keymap.ts) */
const FIXED_KEYS: [string, string][] = [
  ['Left click', 'Select a part (Ctrl / Shift-click: add or remove)'],
  ['Left drag', 'Box select: left→right takes parts fully inside, right→left also parts it touches'],
  ['Middle drag', 'Pan (2D, in the screen plane)'],
  ['Right drag', 'Rotate the view (3D). A dotted circle shows in the middle: start inside it to turn around what is at the centre of the view, outside it to turn around the whole view'],
  ['Mouse wheel', 'Zoom in / out at the cursor'],
  ['Delete / Backspace', 'Delete selected'],
  ['Enter / Backspace', 'Finish / undo point while drawing a cut line'],
  ['Arrow keys', 'Section clip / Cut: move the highlighted plane one step (its snap distance, or 1 mm; Shift: ten steps)'],
  ['Enter / Esc', 'Apply the preview / leave whatever is running: Esc closes the open tool with its preview and picks, drawing and pick modes and the move / rotate handles (pressed again it clears the selection). Without a preview, Enter presses the suggested (blue) button of the open tool: Preview, Apply, Auto repair…'],
];

function HoverHelpToggle() {
  const [on, setOn] = useState(hoverHelpOn());
  return (
    <label className="check hover-help-toggle">
      <input
        type="checkbox"
        checked={on}
        onChange={(e) => {
          setHoverHelp(e.target.checked);
          setOn(e.target.checked);
        }}
      />{' '}
      Explain a function when the cursor rests on it for 1.5 seconds
    </label>
  );
}

export function ShortcutsDialog() {
  const open = useStore((s) => s.showShortcuts);
  useKeys();
  /** the function waiting for its new key */
  const [editing, setEditing] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!open) setEditing(null);
  }, [open]);
  useEffect(() => {
    if (!editing) return;
    // the next key press is the new shortcut: nothing else may act on it
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key === 'Escape') return setEditing(null);
      const combo = comboOf(e);
      if (!combo) return;
      const label = KEY_ACTIONS.find((a) => a.id === editing)?.label ?? '';
      const r = setKey(editing, combo);
      if (r.error) return setNote(r.error);
      setNote(r.taken ? `${combo} now runs "${label}". It was taken from "${r.taken}".` : `${combo} now runs "${label}".`);
      setEditing(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [editing]);
  if (!open) return null;
  const groups = [...new Set(KEY_ACTIONS.map((a) => a.group))];
  return (
    <Modal title="Keyboard shortcuts" onClose={() => setState({ showShortcuts: false })}>
      <HoverHelpToggle />
      <p className="keys-hint">
        Click a key to change it, then press the new key (with Ctrl, Shift or Alt if you like). Your keys are saved in this browser on this computer, so everyone who opens the link sets their own; Export saves them as a file and Import loads such a file on another computer or browser. Some
        combinations belong to the browser (Ctrl+W, Ctrl+T, Ctrl+N) and cannot be used.
      </p>
      <div className="keys-bar">
        <span className="keys-note" role="status">{note}</span>
        <button
          className="btn"
          title="Save the shortcuts as a file, to use them on another computer or browser"
          onClick={async () => {
            setEditing(null);
            const name = await saveFile('autonest-shortcuts.json', exportKeys(), 'application/json');
            if (name) setNote(`Shortcuts saved as ${name}.`);
          }}
        >
          Export
        </button>
        <button className="btn" title="Load shortcuts from an exported file; they replace the ones in use" onClick={() => { setEditing(null); fileRef.current?.click(); }}>
          Import
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          hidden
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (!f) return;
            const r = importKeys(await f.text());
            setNote(r.error ?? (r.changed ? `Shortcuts loaded from ${f.name}: ${r.changed} ${r.changed === 1 ? 'differs' : 'differ'} from the defaults.` : `Shortcuts loaded from ${f.name}: all are the defaults.`));
          }}
        />
        <button
          className="btn"
          disabled={!anyCustom()}
          onClick={() => {
            resetKey();
            setEditing(null);
            setNote('All shortcuts are back to the defaults.');
          }}
        >
          Reset all to default
        </button>
      </div>
      <div className="keys-scroll">
        <table className="shortcuts keys-edit">
          <tbody>
            {groups.map((g) => [
              <tr key={g} className="keys-group">
                <th colSpan={3}>{g}</th>
              </tr>,
              ...KEY_ACTIONS.filter((a) => a.group === g).map((a) => {
                const keys = keysOf(a.id);
                return (
                  <tr key={a.id} data-key-action={a.id}>
                    <td>{a.label}</td>
                    <td>
                      <button className={`key-btn ${editing === a.id ? 'editing' : ''}`} title="Change this shortcut" onClick={() => { setNote(''); setEditing(editing === a.id ? null : a.id); }}>
                        {editing === a.id ? 'Press a key… (Esc: keep)' : keys.length ? keys.map((k) => <kbd key={k}>{k}</kbd>) : <span className="key-none">no key</span>}
                      </button>
                    </td>
                    <td className="key-tools">
                      {keys.length > 0 && (
                        <button className="mini" title="Remove the key from this function" onClick={() => { setKey(a.id, ''); setEditing(null); setNote(`"${a.label}" has no key now.`); }}>
                          Clear
                        </button>
                      )}
                      {isCustom(a.id) && (
                        <button className="mini" title={`Back to the default: ${a.keys.join(' / ')}`} onClick={() => { resetKey(a.id); setEditing(null); setNote(`"${a.label}" is back to ${a.keys.join(' / ')}.`); }}>
                          Reset
                        </button>
                      )}
                    </td>
                  </tr>
                );
              }),
            ])}
            <tr className="keys-group">
              <th colSpan={3}>Mouse and fixed keys</th>
            </tr>
            {FIXED_KEYS.map(([k, v]) => (
              <tr key={k}>
                <td colSpan={2}>{v}</td>
                <td>
                  <kbd>{k}</kbd>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Modal>
  );
}

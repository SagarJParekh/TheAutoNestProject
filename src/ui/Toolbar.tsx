import { useRef, type ReactNode } from 'react';
import { Icon } from './icons';
import { ThemeMenu } from './ThemeMenu';
import { BuildTabs } from './build/BuildPanels';
import { setWorkspace } from '../state/buildActions';
import { getState, jumpHistory, redo, setState, undo, undoLabel, useStore } from '../state/store';
import { useState } from 'react';
import { importFiles, setImportQuality, setTool } from '../state/actions';
import { arrangeOnBed } from '../state/featureActions';
import { viewerApi } from '../viewer/api';
import { importableExtensions } from '../loaders/registry';
import type { DisplayMode, ToolId } from '../state/types';

const TOOLS: { id: ToolId; label: string; short?: string; icon: ReactNode; key: string }[] = [
  { id: 'transform', label: 'Transform', icon: Icon.transform, key: 'T' },
  { id: 'shapes', label: 'Shapes', icon: Icon.shapes, key: 'palette: shape' },
  { id: 'clip', label: 'Clip & Cut', icon: Icon.cut, key: 'C / X' },
  { id: 'repair', label: 'Repair', icon: Icon.repair, key: 'R' },
  { id: 'boolean', label: 'Boolean', icon: Icon.boolean, key: 'palette: boolean' },
  { id: 'hollow', label: 'Hollow', icon: Icon.hollow, key: 'H' },
  { id: 'lattice', label: 'Lattice', icon: Icon.lattice, key: 'palette: lattice' },
  { id: 'perforate', label: 'Perforate', icon: Icon.perforate, key: 'P' },
  { id: 'extrude', label: 'Extrude', icon: Icon.extrude, key: 'E' },
  { id: 'label', label: 'Label', icon: Icon.label, key: 'L' },
  { id: 'texture', label: 'Texture', icon: Icon.texture, key: 'K' },
  { id: 'align', label: 'Align', icon: Icon.align, key: 'A' },
  { id: 'props', label: 'Props', icon: Icon.props, key: 'S' },
  { id: 'offset', label: 'Offset', icon: Icon.offset, key: 'U' },
  { id: 'blend', label: 'Fillet & Chamfer', short: 'Fillet', icon: Icon.fillet, key: 'palette: fillet' },
  { id: 'wrap', label: 'Shrinkwrap', icon: Icon.wrap, key: 'palette: wrap' },
  { id: 'remesh', label: 'Remesh', icon: Icon.remesh, key: 'palette: remesh' },
  { id: 'solidify', label: 'Surface to Solid', short: 'Surf→Solid', icon: Icon.solidify, key: 'palette: surface' },
  { id: 'vc', label: 'VC Module', icon: Icon.mould, key: 'palette: vc' },
  { id: 'measure', label: 'Measure & Dimensions', short: 'Measure', icon: Icon.measure, key: 'D / I' },
  { id: 'report', label: 'Report', icon: Icon.report, key: 'N' },
];

export function Toolbar() {
  const fileRef = useRef<HTMLInputElement>(null);
  const tool = useStore((s) => s.tool);
  const workspace = useStore((s) => s.workspace);
  const gizmo = useStore((s) => s.gizmo);
  const display = useStore((s) => s.display);
  const ortho = useStore((s) => s.orthographic);
  const grid = useStore((s) => s.showGrid);
  const zooming = useStore((s) => s.zoomWindow);
  const importQuality = useStore((s) => s.settings.importQuality);
  const undoText = useStore((s) => undoLabel(s));
  const redoText = useStore((s) => undoLabel(s, true));
  const canUndo = undoText !== null;
  const canRedo = redoText !== null;
  const accept = [...importableExtensions(), 'f3d', 'bin', 'prt'].map((e) => '.' + e).join(',');

  return (
    <header className="toolbar">
      <div className="tb-row">
      <div className="brand">
        {Icon.cube}
        <span>AutoNest</span>
      </div>
      <div className="workspace-switch" role="tablist" aria-label="Unit">
        <button role="tab" aria-selected={workspace === 'prep'} className={workspace === 'prep' ? 'active' : ''} onClick={() => setWorkspace('prep')}>
          Mesh prep
        </button>
        <button role="tab" aria-selected={workspace === 'build'} className={workspace === 'build' ? 'active' : ''} onClick={() => setWorkspace('build')}>
          Build generation
        </button>
      </div>
      <div className="tb-group">
        <button className="tb" title="Open files (Ctrl+O)" onClick={() => fileRef.current?.click()}>
          {Icon.open}
          <span>Open</span>
        </button>
        <select
          className="tb-select"
          value={importQuality}
          title="Tessellation quality for STEP / IGES / BREP imports (finer = more triangles)"
          onChange={(e) => setImportQuality(e.target.value as 'draft' | 'normal' | 'fine' | 'ultra')}
        >
          <option value="draft">CAD: Draft</option>
          <option value="normal">CAD: Normal</option>
          <option value="fine">CAD: Fine</option>
          <option value="ultra">CAD: Ultra</option>
        </select>
        {workspace === 'prep' && (
          <button className="tb" title="Export (Ctrl+E)" onClick={() => setState({ showExport: true })}>
            {Icon.export}
            <span>Export</span>
          </button>
        )}
        <input
          ref={fileRef}
          type="file"
          multiple
          accept={accept}
          hidden
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = '';
            if (files.length) importFiles(files);
          }}
        />
      </div>
      <div className="tb-group">
        <button className="tb icon" disabled={!canUndo} title={`Undo ${undoText ?? ''} (Ctrl+Z)`} onClick={() => undo()}>
          {Icon.undo}
        </button>
        <button className="tb icon" disabled={!canRedo} title={`Redo ${redoText ?? ''} (Ctrl+Shift+Z)`} onClick={() => redo()}>
          {Icon.redo}
        </button>
        <HistoryMenu />
      </div>
      {workspace === 'prep' && (
      <>
      <div className="tb-group">
        <button
          className={`tb icon ${tool === 'transform' && gizmo === 'none' ? 'active' : ''}`}
          title="Cursor: select and view parts, no handles"
          data-help-text="Cursor: click parts to select them and look around the view, without move or rotate handles. Imported parts open in this mode."
          onClick={() => {
            setTool('transform');
            setState({ gizmo: 'none' });
          }}
        >
          {Icon.cursor}
        </button>
        <button
          className={`tb icon ${tool === 'transform' && gizmo === 'translate' ? 'active' : ''}`}
          title="Move gizmo (W)"
          onClick={() => {
            setTool('transform');
            setState({ gizmo: 'translate' });
          }}
        >
          {Icon.move}
        </button>
        <button
          className={`tb icon ${tool === 'transform' && gizmo === 'place' ? 'active' : ''}`}
          title="Pick and place: drag parts with the mouse (Y). Shift-drag moves up/down, Ctrl snaps to 1 mm"
          onClick={() => {
            setTool('transform');
            setState({ gizmo: getState().gizmo === 'place' && tool === 'transform' ? 'translate' : 'place' });
          }}
        >
          {Icon.hand}
        </button>
        <button
          className={`tb icon ${tool === 'transform' && gizmo === 'rotate' ? 'active' : ''}`}
          title="Rotate gizmo (Q)"
          onClick={() => {
            setTool('transform');
            setState({ gizmo: 'rotate' });
          }}
        >
          {Icon.rotate}
        </button>
        <button
          className="tb icon"
          title="Lay flat: click a face (F)"
          onClick={() => {
            setTool('transform');
            setState({ pickMode: getState().pickMode === 'layflat' ? null : 'layflat' });
          }}
        >
          {Icon.layflat}
        </button>
        <button
          className="tb icon"
          title="Arrange parts side by side in X + Y (the selected parts if several are selected, else all)"
          data-help-text="Arrange parts: lays the parts out side by side in X and Y with the arrange gap, so none overlap — the selected parts if several are selected, otherwise all visible unlocked parts."
          onClick={() => arrangeOnBed(['x', 'y'])}
        >
          {Icon.arrange}
        </button>
      </div>
      </>
      )}
      <div className="tb-spacer" />
      <div className="tb-group">
        <button className="tb icon" title="Fit to view (Home)" onClick={() => viewerApi.current?.fitView()}>
          {Icon.fit}
        </button>
        <button className={`tb icon ${zooming ? 'active' : ''}`} title="Zoom to area: drag a rectangle (Z)" onClick={() => setState({ zoomWindow: !zooming })}>
          {Icon.zoomArea}
        </button>
        <button className={`tb ${ortho ? 'active' : ''}`} title="Toggle orthographic (O)" onClick={() => setState({ orthographic: !ortho })}>
          <span>{ortho ? 'Ortho' : 'Persp'}</span>
        </button>
        <select className="tb-select" value={display} onChange={(e) => setState({ display: e.target.value as DisplayMode })} title="Display mode (M)">
          <option value="shaded">Shaded</option>
          <option value="edges">Shaded + edges</option>
          <option value="wireframe">Wireframe</option>
          <option value="xray">X-ray</option>
        </select>
        <button className={`tb icon ${grid ? 'active' : ''}`} title="Toggle grid (G)" onClick={() => setState({ showGrid: !grid })}>
          {Icon.grid}
        </button>
        <ThemeMenu />
        <button className="tb tb-search" title="Type a command to find any function (Ctrl+K or /)" onClick={() => setState({ showSearch: true })}>
          {Icon.search}
          <span>Type a command…</span>
          <kbd>Ctrl K</kbd>
        </button>
        <button className="tb icon" title="Keyboard shortcuts (?)" onClick={() => setState({ showShortcuts: true })}>
          {Icon.help}
        </button>
      </div>
      </div>
      {workspace === 'build' ? (
        <BuildTabs />
      ) : (
      <div className="tb-row tools-row">
        {TOOLS.map((t) => (
          <button
            key={t.id}
            className={`tb tool ${tool === t.id || (t.id === 'clip' && tool === 'cut') || (t.id === 'measure' && tool === 'dimensions') ? 'active' : ''}`}
            title={t.key.startsWith('palette') ? t.label : `${t.label} (${t.key})`}
            onClick={() => setTool((tool === t.id || (t.id === 'clip' && tool === 'cut') || (t.id === 'measure' && tool === 'dimensions')) && t.id !== 'transform' ? 'transform' : t.id)}
          >
            {t.icon}
            <span>{t.short ?? t.label}</span>
          </button>
        ))}
      </div>
      )}
    </header>
  );
}

/**
 * History: every step that Undo / Redo can take (edits of the parts, and the
 * selections: marked triangles, picked surfaces / planes / edges), newest at
 * the top. Clicking a step goes back (or forward) to just after it.
 */
function HistoryMenu() {
  const [open, setOpen] = useState(false);
  const build = useStore((s) => s.workspace === 'build');
  const past = useStore((s) => (build ? s.buildPast : s.past));
  const future = useStore((s) => (build ? s.buildFuture : s.future));
  const pickOnly = (e: unknown) => !!(e as { pickOnly?: boolean }).pickOnly;
  return (
    <div className="history-menu">
      <button className={`tb icon ${open ? 'active' : ''}`} disabled={!past.length && !future.length} title="History: go back or forward several steps" onClick={() => setOpen(!open)}>
        {Icon.history}
      </button>
      {open && (
        <>
          <div className="history-backdrop" onClick={() => setOpen(false)} />
          <div className="history-list" role="menu">
            <header>History ({build ? 'Build generation' : 'Mesh prep'})</header>
            <ul>
              {[...future].reverse().map((e, i) => (
                <li key={`f${i}`} className="future" onClick={() => jumpHistory(future.length - i)} title="Redo up to this step">
                  {pickOnly(e) && <span className="tag">select</span>}
                  {e.label}
                </li>
              ))}
              <li className="now">● Now</li>
              {[...past].reverse().map((e, i) => (
                <li key={`p${i}`} onClick={() => jumpHistory(-(i + 1))} title="Undo back to before this step">
                  {pickOnly(e) && <span className="tag">select</span>}
                  {e.label}
                </li>
              ))}
              {!past.length && <li className="empty">Nothing to undo</li>}
            </ul>
          </div>
        </>
      )}
    </div>
  );
}

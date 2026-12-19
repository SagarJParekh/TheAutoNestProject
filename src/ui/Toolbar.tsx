import { faceColorsOf } from '../geometry/faceColors';
import { useRef } from 'react';
import { currentKeys, useKeys } from './keymap';
import { Icon } from './icons';
import { Ribbon } from './Ribbon';
import logoBlack from '../assets/brand/lockup-black.webp';
import logoWhite from '../assets/brand/lockup-white.webp';
import logoMark from '../assets/brand/mark.webp';
import { ThemeMenu } from './ThemeMenu';
import { BuildTabs } from './build/BuildPanels';
import { BuildToolRow } from './build/BuildToolRow';
import { setWorkspace } from '../state/buildActions';
import { getState, jumpHistory, redo, setState, undo, undoLabel, useStore } from '../state/store';
import { useState } from 'react';
import { dropToBed, importFiles, setImportQuality, setTool } from '../state/actions';
import { arrangeOnBed } from '../state/featureActions';
import { viewerApi } from '../viewer/api';
import { importableExtensions } from '../loaders/registry';
import type { DisplayMode } from '../state/types';

export function Toolbar() {
  const tip = useKeys();
  const fileRef = useRef<HTMLInputElement>(null);
  const tool = useStore((s) => s.tool);
  const workspace = useStore((s) => s.workspace);
  const topCollapsed = useStore((s) => !!s.panelsCollapsed.top);
  const gizmo = useStore((s) => s.gizmo);
  const importQuality = useStore((s) => s.settings.importQuality);
  const undoText = useStore((s) => undoLabel(s));
  const redoText = useStore((s) => undoLabel(s, true));
  const canUndo = undoText !== null;
  const canRedo = redoText !== null;
  const accept = [...importableExtensions(), 'f3d', 'bin', 'prt'].map((e) => '.' + e).join(',');

  return (
    <header className="toolbar">
      <div className="tb-row">
      <div className="brand" title="Athena Autonest by Imaginarium">
        <img className="logo-light lockup" src={logoBlack} alt="Imaginarium" />
        <img className="logo-dark lockup" src={logoWhite} alt="Imaginarium" />
        <img className="mark" src={logoMark} alt="Imaginarium" />
        <span className="product">Athena Autonest</span>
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
        <button className="tb primary" title={tip('Open files (Ctrl+O)')} onClick={() => fileRef.current?.click()}>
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
          <button className="tb" title={tip('Export (Ctrl+E)')} onClick={() => setState({ showExport: true })}>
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
        <button className="tb icon" disabled={!canUndo} title={tip(`Undo ${undoText ?? ''} (Ctrl+Z)`)} onClick={() => undo()}>
          {Icon.undo}
        </button>
        <button className="tb icon" disabled={!canRedo} title={tip(`Redo ${redoText ?? ''} (Ctrl+Shift+Z)`)} onClick={() => redo()}>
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
          title={tip('Move gizmo (W)')}
          onClick={() => {
            setTool('transform');
            setState({ gizmo: 'translate', transformTab: 'place' });
          }}
        >
          {Icon.move}
        </button>
        <button
          className={`tb icon ${tool === 'transform' && gizmo === 'place' ? 'active' : ''}`}
          title={tip('Pick and place: drag parts with the mouse (Y). Shift-drag moves up/down, Ctrl snaps to 1 mm')}
          onClick={() => {
            setTool('transform');
            setState({ gizmo: getState().gizmo === 'place' && tool === 'transform' ? 'translate' : 'place', transformTab: 'place' });
          }}
        >
          {Icon.hand}
        </button>
        <button
          className={`tb icon ${tool === 'transform' && gizmo === 'rotate' ? 'active' : ''}`}
          title={tip('Rotate gizmo (Q)')}
          onClick={() => {
            setTool('transform');
            setState({ gizmo: 'rotate', transformTab: 'place' });
          }}
        >
          {Icon.rotate}
        </button>
        <button
          className="tb icon"
          title={tip('Lay flat: click a face (F)')}
          onClick={() => {
            setTool('transform');
            setState({ pickMode: getState().pickMode === 'layflat' ? null : 'layflat' });
          }}
        >
          {Icon.layflat}
        </button>
        <button
          className="tb icon"
          title={tip('Drop to bed (B)')}
          data-help-text="Drop to bed: moves the selected parts straight down or up so their lowest point stands on the bed (Z = 0)."
          onClick={() => dropToBed()}
        >
          {Icon.drop}
        </button>
        <button
          className="tb icon"
          title="Arrange parts side by side in X + Y (the selected parts if several are selected, else all)"
          data-help-text="Arrange parts: lays the parts out side by side in X and Y with the arrange gap, so none overlap: the selected parts if several are selected, otherwise all visible unlocked parts."
          onClick={() => arrangeOnBed(['x', 'y'])}
        >
          {Icon.arrange}
        </button>
      </div>
      </>
      )}
      <div className="tb-spacer" />
      <div className="tb-group">
        <ThemeMenu />
        <button className="tb tb-search" title={tip('Type a command to find any function (Ctrl+K or /)')} onClick={() => setState({ showSearch: true })}>
          {Icon.search}
          <span>Find a function</span>
          {currentKeys('Ctrl+K') && <kbd>{currentKeys('Ctrl+K').split(' / ')[0]}</kbd>}
        </button>
        <button className="tb icon" title={tip('Keyboard shortcuts (?)')} onClick={() => setState({ showShortcuts: true })}>
          {Icon.help}
        </button>
      </div>
      </div>
      {topCollapsed ? null : workspace === 'build' ? (
        <>
          <BuildTabs />
          <BuildToolRow />
        </>
      ) : (
        <Ribbon />
      )}
    </header>
  );
}

/**
 * View controls, at the right end of the strip above the 3D view: fit, zoom to an area,
 * perspective / orthographic, how parts are drawn, and the grid.
 */
export function ViewBar() {
  const tip = useKeys();
  const display = useStore((s) => s.display);
  const ortho = useStore((s) => s.orthographic);
  const grid = useStore((s) => s.showGrid);
  const fileColors = useStore((s) => s.fileColors);
  // only offered while a part on screen came with colours
  const hasColors = useStore((s) => s.parts.some((p) => faceColorsOf(p.mesh)));
  const zooming = useStore((s) => s.zoomWindow);
  return (
    <div className="view-bar" role="toolbar" aria-label="View">
      <button className="tb" title="Fit to view (Home)" onClick={() => viewerApi.current?.fitView()}>
        {Icon.fit}
        <span>Fit</span>
      </button>
      <button className={`tb icon ${zooming ? 'active' : ''}`} title={tip('Zoom to area: drag a rectangle (Z)')} onClick={() => setState({ zoomWindow: !zooming })}>
        {Icon.zoomArea}
      </button>
      <button className={`tb ${ortho ? 'active' : ''}`} title={tip('Switch between perspective and orthographic (O)')} onClick={() => setState({ orthographic: !ortho })}>
        <span>{ortho ? 'Orthographic' : 'Perspective'}</span>
      </button>
      <select className="tb-select" value={display} onChange={(e) => setState({ display: e.target.value as DisplayMode })} title={tip('Display mode (M)')}>
        <option value="shaded">Shaded</option>
        <option value="edges">Shaded + edges</option>
        <option value="wireframe">Wireframe</option>
        <option value="xray">X-ray</option>
      </select>
      <button className={`tb ${grid ? 'active' : ''}`} title={tip('Toggle grid (G)')} onClick={() => setState({ showGrid: !grid })}>
        {Icon.grid}
        <span>Grid</span>
      </button>
      {hasColors && (
        <button
          className={`tb ${fileColors ? 'active' : ''}`}
          data-file-colors
          title="Show parts in the colours saved in their file (coloured STL)"
          onClick={() => setState({ fileColors: !fileColors })}
        >
          <span>Original colours</span>
        </button>
      )}
    </div>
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
              <li className="now">Now</li>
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

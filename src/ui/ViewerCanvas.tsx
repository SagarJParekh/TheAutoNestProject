import { useCallback, useEffect, useRef } from 'react';
import { Viewer } from '../viewer/Viewer';
import { viewerApi } from '../viewer/api';
import { getState, notify, setState, setTransform, updateParts, useStore, type AppState } from '../state/store';
import { supportLift } from '../state/buildSupports';
import { clipAtFace, moveClipTo } from '../state/clipActions';
import { RAFT, SUP, addSupportAt, touchPointAt, buildDisplayParts, currentPrinter, editPlacements, isHiddenKey, moveSupport, partOfKey, pickingCopies, selectBuildPart, selectTouchPoints, supportTouchPoints, type TouchPoint } from '../state/buildActions';
import { quaternionOf } from '../state/math';
import type { Part } from '../state/types';
import { layFlat, onContourPick, pickFace, requestEdges, select } from '../state/actions';
import { pickFaceFor } from '../state/repairActions';
import { onPointPick } from '../state/featureActions';
import { onMeasurePick, setMeasureLabel } from '../state/measureActions';
import { onSharpEdgePick } from '../state/modifyActions';
import { onBridgeEdgePick, onBrush, onLassoDone, onPolylineDone, onTrianglePick, onVertexPick, onWindowMark } from '../state/editActions';

const SLOT_TEXT: Record<string, string> = {
  primary: 'Click a face to select it',
  flip: 'Click the faces whose normals should be flipped',
  alignSource: 'Click the faces to move, one after the other (all on the part that moves); click a picked face again to take it out',
  alignTarget: 'Click the target faces in the same order (face 1 → target 1, …) on the other parts',
  propsA: 'Click the face the props start from',
  propsB: 'Click the face or shell the props should reach',
  texture: 'Click the face to texture',
  offset: 'Click the face to offset',
};

const POINT_TEXT: Record<string, string> = {
  label: 'Click where the label should go',
  propStart: 'Click the point where the prop starts',
  propEnd: 'Click the point where the prop ends',
  perfPoint: 'Click to add hole locations (click Done when finished)',
};

function PointBanner() {
  const slot = useStore((s) => s.pointSlot);
  return <>{POINT_TEXT[slot]}</>;
}

function FaceBanner() {
  const slot = useStore((s) => s.pickSlot);
  return <>{SLOT_TEXT[slot]}</>;
}

/**
 * What the viewer shows: the Prep parts, or in Build Generation the parts of
 * the active build inside the printer's build volume (no editing tools).
 */
let lastBuild: { gen: AppState['buildGen']; tick: number; parts: Part[] } | null = null;
let lastView: { src: AppState; view: AppState } | null = null;
function viewState(s: AppState): AppState {
  if (s.workspace !== 'build') return s;
  if (lastView && lastView.src === s) return lastView.view;
  if (!lastBuild || lastBuild.gen !== s.buildGen || lastBuild.tick !== s.supportTick)
    lastBuild = { gen: s.buildGen, tick: s.supportTick, parts: buildDisplayParts(s.buildGen, s.buildGen.active, true) };
  const printer = currentPrinter(s.buildGen);
  const checks = s.buildGen.checks && s.buildGen.checks.build === s.buildGen.active ? s.buildGen.checks : null;
  // after a collision / interlock check: show only the parts involved, with markers where they collide
  const involved = checks
    ? new Set([...(checks.collisions ?? []).flatMap((c) => [c.a, c.b]), ...(checks.stuck ?? [])])
    : null;
  let shown = s.buildGen.hidden?.length ? lastBuild.parts.filter((p) => !isHiddenKey(s.buildGen, p.id)) : lastBuild.parts;
  // editing supports by hand: the rafts are hidden too (with the platform), nothing in the way below the parts
  if (s.supportEdit) shown = shown.filter((p) => !p.id.endsWith(RAFT));
  const parts = checks?.showOnly && involved?.size ? shown.filter((p) => involved.has(p.id)) : shown;
  const edit = s.buildEdit ?? 'select';
  const view: AppState = {
    ...s,
    parts,
    tool: edit === 'select' ? 'build' : 'transform',
    gizmo: edit === 'move' ? 'translate' : edit === 'rotate' ? 'rotate' : edit === 'drag' ? 'place' : 'none',
    markers: checks?.collisions?.length ? checks.collisions.flatMap((c) => c.points) : null,
    pickMode: null,
    preview: null,
    selection: (() => {
      // editing by hand (or picking copies) works on single copies; otherwise selecting a part selects all its copies
      if (pickingCopies(s)) return s.selection.filter((k) => parts.some((p) => p.id === k));
      const ids = new Set(s.selection.map(partOfKey));
      return parts.filter((p) => ids.has(partOfKey(p.id))).map((p) => p.id);
    })(),
    clipEnabled: s.buildClip.on,
    clip: { axis: 'z', azimuth: 0, elevation: 0, offset: s.buildClip.z, flip: s.buildClip.above },
    zoomWindow: false,
    lassoMode: false,
    polyMode: false,
    buildView: { volume: printer.volume, margin: s.buildGen.margin, zOffset: s.buildGen.zOffset, hidePlatform: !!s.supportEdit || s.buildHidePlatform },
    supportPoints: s.supportEdit ? touchOverlay(s) : null,
    // locked copies: the gizmo only offers their free axes, pick & place only moves them along free axes
    gizmoLocks: s.selection.length === 1 ? (s.buildGen.locks?.[s.selection[0]] ?? null) : null,
    multiGizmo: true,
    pickSkipSuffix: s.supportEdit === 'add' ? SUP : undefined,
    placeLocks: s.buildGen.locks ? Object.fromEntries(Object.entries(s.buildGen.locks).map(([k, L]) => [k, L.t])) : null,
  };
  lastView = { src: s, view };
  return view;
}

/** Support touch points while editing supports: generated ones light blue, ones added by hand green, selected ones yellow. */
let lastTouch: { key: unknown[]; value: NonNullable<AppState['supportPoints']> } | null = null;
function touchOverlay(s: AppState): NonNullable<AppState['supportPoints']> {
  const key = [s.buildGen, s.supportTick, s.supportSel, s.supportGhost, s.supportHover];
  if (lastTouch && key.every((k, i) => k === lastTouch!.key[i])) return lastTouch.value;
  const pts = supportTouchPoints(s.buildGen);
  const sel = new Set(s.supportSel.map((x) => `${x.key}|${x.i}`));
  const pos = new Float32Array(pts.length * 3), col = new Float32Array(pts.length * 3);
  pts.forEach((t, k) => {
    pos.set(t.world, k * 3);
    col.set(sel.has(`${t.key}|${t.i}`) ? [1, 0.82, 0.2] : t.manual >= 0 ? [0.3, 0.92, 0.45] : [0.6, 0.86, 1], k * 3);
  });
  lastTouch = { key, value: { pos, col, ghost: s.supportGhost, hover: s.supportEdit === 'add' ? s.supportHover : null } };
  return lastTouch.value;
}

/**
 * Editing supports (select mode): left button on a touch point selects it
 * (Ctrl / Shift toggles) and dragging it moves the support over the part;
 * a left drag elsewhere selects every touch point in the rectangle, a click
 * on nothing clears the selection. Other buttons orbit as usual.
 */
function useSupportMouse(el: () => HTMLDivElement | null, on: boolean) {
  useEffect(() => {
    const box = el();
    if (!on || !box) return;
    const near = (x: number, y: number): TouchPoint | null => {
      const v = viewerApi.current?.viewer;
      if (!v) return null;
      let best: TouchPoint | null = null, bd = 10;
      for (const t of supportTouchPoints()) {
        const p = v.toScreen(t.world);
        if (!p) continue;
        const d = Math.hypot(p[0] - x, p[1] - y);
        if (d < bd) (bd = d), (best = t);
      }
      return best;
    };
    let drag: { x: number; y: number; hit: TouchPoint | null; mods: boolean; moved: boolean; div: HTMLDivElement | null } | null = null;
    const down = (e: PointerEvent) => {
      if (e.button !== 0 || !(e.target instanceof HTMLCanvasElement)) return;
      const r = (e.target as HTMLCanvasElement).getBoundingClientRect();
      // the view cube in the corner keeps working
      if (e.clientX - r.left < 126 && r.bottom - e.clientY < 126) return;
      e.stopPropagation();
      e.preventDefault();
      // on a dot, or anywhere on a support's rod / tip / branch
      let hit = near(e.clientX, e.clientY);
      if (!hit) {
        const info = viewerApi.current?.viewer?.pick(e.clientX, e.clientY);
        if (info?.partId.endsWith(SUP)) hit = touchPointAt(info.partId, info.point);
      }
      drag = { x: e.clientX, y: e.clientY, hit, mods: e.ctrlKey || e.metaKey || e.shiftKey, moved: false, div: null };
    };
    const move = (e: PointerEvent) => {
      const v = viewerApi.current?.viewer;
      if (!drag) {
        if (e.target instanceof HTMLCanvasElement) e.target.style.cursor = near(e.clientX, e.clientY) ? 'move' : 'pointer';
        return;
      }
      if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 4) return;
      drag.moved = true;
      if (drag.hit) {
        // the new place: where the cursor is on the same copy
        const info = v?.pick(e.clientX, e.clientY, drag.hit.key);
        setState({ supportGhost: info && info.partId === drag.hit.key ? info.point : null });
        return;
      }
      if (!drag.div) {
        drag.div = document.createElement('div');
        drag.div.className = 'box-select';
        drag.div.style.cssText = 'position:fixed;border:2px dashed #0b8cd4;background:rgba(11,140,212,0.1);pointer-events:none;z-index:50';
        document.body.appendChild(drag.div);
      }
      const x0 = Math.min(drag.x, e.clientX), y0 = Math.min(drag.y, e.clientY);
      Object.assign(drag.div.style, { left: `${x0}px`, top: `${y0}px`, width: `${Math.abs(e.clientX - drag.x)}px`, height: `${Math.abs(e.clientY - drag.y)}px` });
    };
    const up = (e: PointerEvent) => {
      if (!drag) return;
      const d = drag;
      drag = null;
      e.stopPropagation();
      d.div?.remove();
      const v = viewerApi.current?.viewer;
      if (d.hit) {
        const ghost = getState().supportGhost;
        if (d.moved) {
          setState({ supportGhost: null });
          if (ghost) moveSupport(d.hit, ghost);
          return;
        }
        selectTouchPoints([{ key: d.hit.key, i: d.hit.i }], d.mods ? 'toggle' : 'set');
        return;
      }
      if (d.moved && v) {
        const x0 = Math.min(d.x, e.clientX), x1 = Math.max(d.x, e.clientX), y0 = Math.min(d.y, e.clientY), y1 = Math.max(d.y, e.clientY);
        const inside = supportTouchPoints().filter((t) => {
          const p = v.toScreen(t.world);
          return p && p[0] >= x0 && p[0] <= x1 && p[1] >= y0 && p[1] <= y1;
        });
        selectTouchPoints(inside.map((t) => ({ key: t.key, i: t.i })), d.mods ? 'add' : 'set');
        return;
      }
      if (!d.mods) selectTouchPoints([]);
    };
    box.addEventListener('pointerdown', down, true);
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    return () => {
      box.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      drag?.div?.remove();
      setState({ supportGhost: null });
    };
  }, [on, el]);
}

/**
 * Adding supports: a reference point follows the mouse over the parts (where
 * the support would touch: under a surface facing up it is the surface facing
 * down below it), with a line down to where the support would stand.
 */
function useSupportHover(el: () => HTMLDivElement | null, on: boolean) {
  useEffect(() => {
    const box = el();
    if (!on || !box) return;
    let frame = 0;
    let last: { x: number; y: number } | null = null;
    const update = () => {
      frame = 0;
      const v = viewerApi.current?.viewer;
      if (!v || !last) return;
      const info = v.pick(last.x, last.y);
      if (!info || info.partId.endsWith(SUP)) return setState({ supportHover: null });
      const down: [number, number, number] = [0, 0, -1];
      let at = info.point;
      if (info.normal[2] > -0.02) {
        // a surface facing up (or a wall): the support goes under the surface facing down below the point
        const below = v.castRay([at[0], at[1], at[2] - 1e-3], down, { onlyPart: info.partId, minDistance: 1e-3 });
        if (!below) return setState({ supportHover: null });
        at = below.point;
      }
      const z0 = getState().buildGen.zOffset;
      const foot = v.castRay([at[0], at[1], at[2] - 1e-3], down, { onlyPart: info.partId, minDistance: 0.05 });
      setState({ supportHover: { at, foot: foot ? foot.point : [at[0], at[1], z0] } });
    };
    const move = (e: PointerEvent) => {
      if (!(e.target instanceof HTMLCanvasElement) || e.buttons) return;
      last = { x: e.clientX, y: e.clientY };
      if (!frame) frame = requestAnimationFrame(update);
    };
    const leave = () => setState({ supportHover: null });
    box.addEventListener('pointermove', move);
    box.addEventListener('pointerleave', leave);
    return () => {
      box.removeEventListener('pointermove', move);
      box.removeEventListener('pointerleave', leave);
      if (frame) cancelAnimationFrame(frame);
      setState({ supportHover: null });
    };
  }, [on, el]);
}

/** Build generation: vertical slider that cuts the build at a height, to look inside. */
function BuildClipSlider() {
  const clip = useStore((s) => s.buildClip);
  const top = useStore((s) => {
    const b = s.buildGen.builds[s.buildGen.active];
    return Math.ceil(Math.max(b?.height ?? 0, 10) + 1);
  });
  const set = (patch: Partial<typeof clip>) => setState((s) => ({ buildClip: { ...s.buildClip, ...patch } }));
  const z = Math.min(clip.z, top);
  return (
    <div className={`clip-slider ${clip.on ? 'on' : ''}`} title="Cut the build at a height to look inside">
      <label className="clip-toggle">
        <input type="checkbox" checked={clip.on} onChange={(e) => set({ on: e.target.checked, z })} />Z cut
      </label>
      <span className="clip-value">{z.toFixed(1)} mm</span>
      <input
        type="range"
        min={0}
        max={top}
        step={0.5}
        value={z}
        disabled={!clip.on}
        onChange={(e) => set({ z: Number(e.target.value) })}
        aria-label="Cut height"
      />
      <button className="mini" disabled={!clip.on} onClick={() => set({ above: !clip.above })} title="Show the parts below or above the cut">
        {clip.above ? 'Showing above' : 'Showing below'}
      </button>
    </div>
  );
}

/** What the contour pick is waiting for: a section contour, or a subcontour's start / end. */
function ContourBanner() {
  const sub = useStore((s) => s.settings.joint.basis === 'subcontours');
  const odd = useStore((s) => s.settings.joint.picks.length % 2 === 1);
  return <>{!sub ? 'Click on the part next to the section contour to joint' : odd ? 'Click the end of the subcontour on the same contour' : 'Click the start of the subcontour on the contour'}</>;
}

export function ViewerCanvas() {
  const ref = useRef<HTMLDivElement>(null);
  const pickMode = useStore((s) => s.pickMode);
  const zooming = useStore((s) => s.zoomWindow);
  const lassoing = useStore((s) => s.lassoMode);
  const drawing = useStore((s) => s.polyMode);
  const measuring = useStore((s) => s.tool === 'measure');
  const placing = useStore((s) => s.tool === 'transform' && s.gizmo === 'place' && !s.pickMode);
  const building = useStore((s) => s.workspace === 'build');
  const supportEdit = useStore((s) => (s.workspace === 'build' ? s.supportEdit : null));
  const host = useCallback(() => ref.current, []);
  useSupportMouse(host, supportEdit === 'select');
  useSupportHover(host, supportEdit === 'add');

  useEffect(() => {
    const el = ref.current!;
    const viewer = new Viewer(el, {
      onPick(info, mods) {
        const s = getState();
        if (s.workspace === 'build') {
          // adding / removing supports by hand
          if (s.supportEdit) {
            if (s.supportEdit === 'add' && info) {
              if (info.partId.endsWith(SUP)) notify('info', 'Click on the part (not on a support) where it needs a support');
              else addSupportAt(info.partId, info.point);
            }
            return;
          }
          // a click on a support picks that one support for editing (Delete removes it, dragging its dot moves it)
          if (info?.partId.endsWith(SUP)) {
            const t = touchPointAt(info.partId, info.point);
            if (t) {
              setState({ supportEdit: 'select', supportSel: [{ key: t.key, i: t.i }] });
              return;
            }
          }
          // Build generation: clicks only select parts (Ctrl / Shift toggles)
          // a click on a copy's supports selects the copy
          selectBuildPart(info?.partId?.replace(SUP, '').replace(RAFT, '') ?? null, mods.ctrl || mods.shift);
          return;
        }
        if (s.pickMode === 'layflat') {
          if (info) layFlat(info.partId, info.normal);
          return;
        }
        if (s.pickMode === 'clipPlane') {
          if (info) clipAtFace(info.point, info.normal);
          return;
        }
        if (s.pickMode === 'face') {
          if (info) {
            if (s.pickSlot === 'primary') pickFace(info.partId, info.faceIndex);
            else pickFaceFor(s.pickSlot, info.partId, info.faceIndex);
          }
          return;
        }
        if (s.pickMode === 'triangle') {
          if (info) onTrianglePick(info);
          return;
        }
        if (s.pickMode === 'sharpEdge') {
          if (info) onSharpEdgePick(info);
          return;
        }
        if (s.pickMode === 'edge') {
          onBridgeEdgePick(info, mods.clientX, mods.clientY, mods.shift);
          return;
        }
        if (s.pickMode === 'vertex') {
          onVertexPick(info, mods.clientX, mods.clientY);
          return;
        }
        if (s.pickMode === 'pivot') {
          // Rotate about a vertex: the corner nearest to the click
          const at = viewerApi.current?.viewer?.vertexAt(mods.clientX, mods.clientY);
          if (!at) return notify('info', 'Click on or next to a corner of a part');
          const r3 = (v: number) => Math.round(v * 1000) / 1000;
          setState({ rotatePoint: [r3(at[0]), r3(at[1]), r3(at[2])], rotateAbout: 'point', pickMode: null, gizmo: 'rotate' });
          return;
        }
        if (s.pickMode === 'point') {
          if (info) onPointPick(info);
          return;
        }
        if (s.tool === 'measure' && !s.pickMode) {
          if (info) onMeasurePick(info);
          return;
        }
        if (s.pickMode === 'contour') {
          if (info) onContourPick(info.point);
          return;
        }
        if (s.pickMode === 'drain') {
          if (info) {
            const h = s.settings.hollow;
            setState({
              settings: { ...s.settings, hollow: { ...h, drainHoles: [...h.drainHoles, { point: info.point, normal: info.normal, partId: info.partId }] } },
              preview: null,
            });
          }
          return;
        }
        // section clip on: a click on a part moves the clip plane(s) there (Ctrl / Shift-click still selects)
        if (s.clipEnabled && !mods.ctrl && !mods.shift) {
          // also where the clip hides the part: clicking into the cut-away space moves the plane back out there
          const at = info?.point ?? viewerApi.current?.viewer?.pick(mods.clientX, mods.clientY, undefined, true)?.point;
          if (at) {
            moveClipTo(at);
            return;
          }
        }
        if (!info) {
          if (!mods.shift && !mods.ctrl) select(null);
          return;
        }
        select(info.partId, mods.ctrl ? 'toggle' : mods.shift ? 'add' : 'set');
      },
      onTransformsEnd(moves) {
        const s = getState();
        if (s.workspace === 'build') {
          // several copies moved / turned together: one hand edit
          const g = s.buildGen;
          editPlacements(
            moves.map(({ id, t }) => {
              const q = quaternionOf(t);
              const part = g.parts.find((p) => p.id === partOfKey(id));
              const lift = part ? supportLift(part, g) : 0;
              return { key: id, position: [t.position[0], t.position[1], t.position[2] - lift] as [number, number, number], quaternion: [q.x, q.y, q.z, q.w] as [number, number, number, number] };
            }),
          );
          return;
        }
        // one undo step for all of them
        const byId = new Map(moves.map((m) => [m.id, m.t]));
        updateParts(moves.length > 1 ? `Move / rotate ${moves.length} parts` : 'Move / rotate', [...byId.keys()], (p) => ({ ...p, transform: byId.get(p.id) ?? p.transform }));
      },
      onTransformEnd(id, t) {
        if (getState().workspace === 'build') {
          // Build generation: hand edits go into the active build
          const q = quaternionOf(t);
          // copies on supports are shown lifted onto them: the placement keeps the height without the lift
          const g = getState().buildGen;
          const part = g.parts.find((p) => p.id === partOfKey(id));
          const lift = part ? supportLift(part, g) : 0;
          editPlacements([{ key: id, position: [t.position[0], t.position[1], t.position[2] - lift], quaternion: [q.x, q.y, q.z, q.w] }]);
          return;
        }
        setTransform(id, t, 'Move / rotate');
      },
      onZoomDone() {
        setState({ zoomWindow: false });
      },
      onLasso(points) {
        onLassoDone(points);
      },
      onBrush(infos, erase) {
        onBrush(infos, erase);
      },
      onRect(x0, y0, x1, y1, erase, crossing) {
        onWindowMark(x0, y0, x1, y1, erase, crossing);
      },
      onPolyline(points, closed) {
        onPolylineDone(points, closed);
      },
      onBoxSelect(ids, add) {
        const s = getState();
        if (s.workspace === 'build' && s.supportEdit) return;
        if (s.workspace === 'build') {
          if (pickingCopies(s)) {
            setState({ selection: add ? [...new Set([...s.selection, ...ids])] : ids });
            return;
          }
          const keys = [...new Set(ids.map((k) => `${partOfKey(k)}#0`))];
          setState({ selection: add ? [...new Set([...s.selection.map((k) => `${partOfKey(k)}#0`), ...keys])] : keys });
          return;
        }
        setState({ selection: add ? [...new Set([...s.selection, ...ids])] : ids });
      },
      onLabelMove(id, offset) {
        setMeasureLabel(id, offset);
      },
      onPlaceEnd(moves) {
        if (getState().workspace === 'build') {
          editPlacements(moves.map((m) => ({ key: m.id, position: m.position })));
          return;
        }
        const at = new Map(moves.map((m) => [m.id, m.position]));
        updateParts(moves.length > 1 ? `Place ${moves.length} parts` : 'Place part', [...at.keys()], (p) => ({
          ...p,
          transform: { ...p.transform, position: at.get(p.id)! },
        }));
      },
    });
    viewer.edgeRequest = requestEdges;
    viewerApi.current = { fitView: (sel) => viewer.fitView(sel), setView: (v) => viewer.setView(v), viewer };
    viewer.sync(viewState(getState()));
    const unsub = useStore.subscribe((s) => viewer.sync(viewState(s)));
    (window as unknown as { __viewer: Viewer; __store: typeof useStore }).__viewer = viewer;
    (window as unknown as { __store: typeof useStore }).__store = useStore;
    return () => {
      unsub();
      viewerApi.current = null;
      viewer.dispose();
    };
  }, []);

  return (
    <div className={`viewport ${pickMode || measuring || supportEdit ? 'picking' : ''} ${zooming ? 'zooming' : ''} ${lassoing || drawing ? 'lassoing' : ''} ${placing ? 'placing' : ''}`} ref={ref}>
      {building && <BuildClipSlider />}
      <div className="cube-turns" aria-label="Turn the view">
        {(
          [
            ['left', '‹', 'Turn to the side on the left'],
            ['right', '›', 'Turn to the side on the right'],
            ['up', '‹', 'Turn to the side above'],
            ['down', '›', 'Turn to the side below'],
            ['back', '⇄', 'Turn to the opposite side (the back of this view)'],
          ] as const
        ).map(([to, glyph, title]) => (
          <button key={to} className={`cube-turn ${to}`} title={title} aria-label={title} onClick={() => viewerApi.current?.viewer?.turnView(to)}>
            <span>{glyph}</span>
          </button>
        ))}
      </div>
      {supportEdit && (
        <div className="pick-banner">
          {supportEdit === 'add'
            ? 'Click on the part to add a support there (a click on top puts it under the surface below)'
            : 'Click a touch point to select it · Ctrl-click adds · drag a touch point to move it · drag on empty space to select several · Delete removes'}
          <button onClick={() => setState({ supportEdit: null })}>Done (Esc)</button>
        </div>
      )}
      {lassoing && (
        <div className="pick-banner">
          Drag around the area to cut out
          <button onClick={() => setState({ lassoMode: false })}>Cancel (Esc)</button>
        </div>
      )}
      {drawing && (
        <div className="pick-banner">
          Click points across the part · Shift snaps angles · double-click / Enter to finish
          <button onClick={() => viewerApi.current?.viewer?.undoPolyPoint()}>Undo point</button>
          <button onClick={() => viewerApi.current?.viewer?.finishPolyline()}>Finish</button>
          <button onClick={() => setState({ polyMode: false })}>Cancel (Esc)</button>
        </div>
      )}
      {zooming && (
        <div className="pick-banner">
          Drag a rectangle to zoom into
          <button onClick={() => setState({ zoomWindow: false })}>Cancel (Esc)</button>
        </div>
      )}
      {pickMode && (
        <div className="pick-banner">
          {pickMode === 'layflat' && 'Click a face to lay it flat on the bed'}
          {pickMode === 'clipPlane' && 'Indicate a face: the IF plane goes on it, at its angle'}
          {pickMode === 'face' && <FaceBanner />}
          {pickMode === 'drain' && 'Click on the surface to place a drain hole'}
          {pickMode === 'contour' && <ContourBanner />}
          {pickMode === 'point' && <PointBanner />}
          {pickMode === 'triangle' && 'Click to mark triangles · click a marked one (or Ctrl-click) to unmark'}
          {pickMode === 'brush' && 'Drag over the surface: every triangle the circle touches is marked · Ctrl-drag to unmark · right-drag to rotate the view'}
          {pickMode === 'window' && 'Drag left to right: triangles completely inside · right to left: also those it touches · Ctrl-drag to unmark'}
          {pickMode === 'vertex' && 'Click three corners to create a triangle'}
          {pickMode === 'pivot' && 'Click a corner (vertex) of a part: the parts turn about that point'}
          {pickMode === 'sharpEdge' && 'Click near sharp edges to fillet / chamfer them (click again to remove)'}
          {pickMode === 'edge' && 'Click next to an open edge (side A), then next to the other border: the bridge is made at once · Shift-click adds more edges to a side'}
          <button onClick={() => setState({ pickMode: null })}>Done (Esc)</button>
        </div>
      )}
    </div>
  );
}

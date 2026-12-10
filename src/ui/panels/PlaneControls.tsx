import { useMemo, type ReactNode } from 'react';
import { Vector3 } from 'three';
import { NumberField, Row, Segmented, Slider, Check } from '../controls';
import type { AxisRow, DirRow, Part, PlaneSettings } from '../../state/types';
import { approxSceneBounds, planeNormal, snapTo, TILT_AXES } from '../../state/math';
import { setState, useStore } from '../../state/store';
import { setViewPlane, togglePickClipPlane } from '../../state/clipActions';

type Axis = 'x' | 'y' | 'z';
const AXES: Axis[] = ['x', 'y', 'z'];
const OFF: AxisRow = { on: false, offset: 0, flip: false };
const AXIS_NORMAL: Record<Axis, [number, number, number]> = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };

/**
 * The cut / clip panel: one row per plane (tick box, side switch, ‹ slider ›
 * and position). Five planes, any combination: X, Y, Z, IF (an indicated
 * face) and VP (parallel to the screen), each with its own snap distance;
 * then which parts it applies to. "Angled plane" swaps the rows for one plane
 * at any angle.
 */
export function AxisCuts({ value, onChange, parts, kind, children }: { value: PlaneSettings; onChange: (p: PlaneSettings) => void; parts: Part[]; kind: 'clip' | 'cut'; children?: ReactNode }) {
  const rows = value.rows ?? { x: OFF, y: OFF, z: { ...OFF, on: true } };
  const face: DirRow = value.face ?? OFF;
  const view: DirRow = value.view ?? OFF;
  const picking = useStore((s) => s.pickMode === 'clipPlane' && (s.planePickTarget ?? 'clip') === kind);
  const focus = useStore((s) => s.planeFocus);
  // the plane the arrow keys move: the one last used here, or the first that is on
  const onKeys = (['x', 'y', 'z'] as const).filter((a) => rows[a].on) as string[];
  if (face.on && face.normal) onKeys.push('face');
  if (view.on && view.normal) onKeys.push('view');
  const keyRow = onKeys.includes(focus ?? '') ? focus : onKeys[0];
  const setRow = (a: Axis, patch: Partial<AxisRow>) => onChange({ ...value, rows: { ...rows, [a]: { ...rows[a], ...patch } } });
  const setFace = (patch: Partial<DirRow>) => onChange({ ...value, rows, face: { ...face, ...patch } });
  const setView = (patch: Partial<DirRow>) => onChange({ ...value, rows, view: { ...view, ...patch } });
  const on = AXES.filter((a) => rows[a].on).length + (face.on && face.normal ? 1 : 0) + (view.on && view.normal ? 1 : 0);
  // IF needs a face first, VP takes the view as it is now
  const faceOn = (v: boolean) => (v && !face.normal ? togglePickClipPlane(kind) : setFace({ on: v }));
  // VP is parallel to the screen: switching it on takes the view as it is at that moment
  const viewOn = (v: boolean) => (v ? setViewPlane(kind, parts) : setView({ on: false }));
  const snapField = (name: string, snap: number | undefined, set: (snap: number) => void) => (
    <NumberField label={name} value={snap ?? 0} min={0} step={0.5} precision={2} width={74} title={`Snap distance of the ${name} plane in mm: it moves in steps of this size (0 = moves freely)`} onChange={(v) => set(Math.max(0, v))} />
  );
  return (
    <div className="axis-cuts">
      <div className="axis-cuts-title">{kind === 'clip' ? 'Clips' : 'Cuts'}</div>
      {value.angled ? (
        <PlaneControls value={value} parts={parts} onChange={onChange} />
      ) : (
        <>
          {AXES.map((a) => (
            <PlaneRow
              key={a}
              id={a}
              keys={keyRow === a}
              name={a.toUpperCase()}
              about={`The ${a.toUpperCase()} plane`}
              row={rows[a]}
              normal={AXIS_NORMAL[a]}
              parts={parts}
              onToggle={(v) => setRow(a, { on: v })}
              onChange={(p) => setRow(a, p)}
            />
          ))}
          <PlaneRow
            name="IF"
            id="face"
            keys={keyRow === 'face'}
            about="IF (Indicate Face): a plane on a face you click, at that face's angle"
            row={face}
            normal={face.normal}
            parts={parts}
            onToggle={faceOn}
            onChange={setFace}
            action={{
              active: picking,
              title: picking ? 'Click a face in the view… (Esc to stop)' : 'Indicate Face: click a face of a part and this plane goes on it, at its angle',
              run: () => togglePickClipPlane(kind),
            }}
          />
          <PlaneRow
            name="VP"
            id="view"
            keys={keyRow === 'view'}
            about="VP (Viewport Plane): a plane parallel to the screen, as the view is turned when you set it"
            row={view}
            normal={view.normal}
            parts={parts}
            onToggle={viewOn}
            onChange={setView}
            action={{ active: false, title: 'Viewport Plane: take the direction of the view as it is now (turn the view, then click again to update)', run: () => setViewPlane(kind, parts) }}
          />
          <div className="plane-snaps" data-help-title="Snap" data-help-text="Snap distance of each plane in mm: the slider, the ‹ › buttons, typed values and clicks on the part move that plane in steps of this size. 0 lets it move freely. Each of the five planes has its own.">
            <span className="plane-snaps-title">Snap (mm)</span>
            {AXES.map((a) => (
              <span key={a}>{snapField(a.toUpperCase(), rows[a].snap, (snap) => setRow(a, { snap, offset: snapTo(rows[a].offset, snap) }))}</span>
            ))}
            <span>{snapField('IF', face.snap, (snap) => setFace({ snap }))}</span>
            <span>{snapField('VP', view.snap, (snap) => setView({ snap }))}</span>
          </div>
        </>
      )}
      <Check checked={!!value.angled} onChange={(angled) => onChange({ ...value, angled, rows })}>
        Angled plane (tilt / free direction)
      </Check>
      {kind === 'clip' && !value.angled && on > 1 && (
        <Row label="Cut away">
          <Segmented
            value={value.combine ?? 'corner'}
            onChange={(c) => onChange({ ...value, combine: c })}
            options={[
              { value: 'corner', label: 'Corner', title: 'Remove only the corner where all the planes meet; the rest of the part stays' },
              { value: 'common', label: 'All sides', title: 'Remove everything past any of the planes; only the common part stays' },
            ]}
          />
        </Row>
      )}
      {kind === 'clip' && (
        <Row label="Show">
          <Segmented
            value={value.show ?? 'solid'}
            onChange={(show) => onChange({ ...value, show })}
            options={[
              { value: 'outline', label: 'Outline', title: 'Keep the whole part and draw only the outline of the section on it: see where the plane cuts before choosing a side' },
              { value: 'open', label: 'Open', title: 'Hide one side and leave the cut open: look inside the part and see its inner shape' },
              { value: 'solid', label: 'Wall', title: 'Hide one side and fill the cut face like a solid wall' },
            ]}
          />
        </Row>
      )}
      {kind === 'clip' && <p className="muted small clip-click-hint">Click on a part to move the planes to that point · Ctrl-click selects parts</p>}
      <p className="muted small clip-click-hint">Arrow keys move the {value.angled ? 'plane' : 'highlighted plane'} one step (Shift: ten)</p>
      <select className="tb-select wide axis-scope" value={value.scope ?? 'all'} onChange={(e) => onChange({ ...value, scope: e.target.value as 'all' | 'selected' })}>
        <option value="all">{kind === 'clip' ? 'Clip all parts' : 'Cut all parts'}</option>
        <option value="selected">{kind === 'clip' ? 'Clip selected parts' : 'Cut selected parts'}</option>
      </select>
      {children}
    </div>
  );
}

/** Icon of a plane row: grey when off, an orange bracket open towards the side that is cut away when on. */
function SideIcon({ row }: { row: AxisRow }) {
  return (
    <svg viewBox="0 0 22 16" width="22" height="16" aria-hidden>
      {!row.on ? (
        <rect x="2" y="2.5" width="18" height="11" rx="3" className="side-off" />
      ) : row.flip ? (
        <path d="M18 2.5H7.5v11H18" className="side-on" />
      ) : (
        <path d="M4 2.5h10.5v11H4" className="side-on" />
      )}
    </svg>
  );
}

/**
 * One plane: tick box (on / off), name (a button on IF and VP: indicate the
 * face / take the view), side switch, ‹ slider › and position along its normal.
 */
function PlaneRow({
  name, id, keys, about, row, normal, parts, onToggle, onChange, action,
}: {
  name: string;
  id: 'x' | 'y' | 'z' | 'face' | 'view';
  /** the arrow keys move this plane */
  keys: boolean;
  about: string;
  row: AxisRow;
  /** direction of the plane; missing until IF / VP is set */
  normal?: [number, number, number];
  parts: Part[];
  onToggle: (on: boolean) => void;
  onChange: (p: Partial<AxisRow>) => void;
  action?: { active: boolean; title: string; run: () => void };
}) {
  const [nx, ny, nz] = normal ?? [0, 0, 0];
  const range = useMemo(() => {
    const b = approxSceneBounds(parts);
    if (b.isEmpty() || !(nx || ny || nz)) return { min: -100, max: 100 };
    let lo = Infinity, hi = -Infinity;
    for (const x of [b.min.x, b.max.x])
      for (const y of [b.min.y, b.max.y])
        for (const z of [b.min.z, b.max.z]) {
          const d = x * nx + y * ny + z * nz;
          lo = Math.min(lo, d);
          hi = Math.max(hi, d);
        }
    const pad = (hi - lo) * 0.02 + 0.01;
    return { min: lo - pad, max: hi + pad };
  }, [parts, nx, ny, nz]);
  const ready = !!normal;
  const snap = row.snap && row.snap > 0 ? row.snap : 0;
  const span = range.max - range.min;
  const clamp = (v: number) => Math.min(range.max, Math.max(range.min, v));
  // ‹ › step by the snap distance, or a millimetre without one (Shift: ten times), never past the ends of the slider
  const unit = snap || 1;
  const step = (dir: number, big: boolean) => {
    const v = snapTo(Math.round((row.offset + dir * unit * (big ? 10 : 1)) * 1000) / 1000, snap);
    if (v < range.min || v > range.max) return;
    onChange({ offset: v, on: true });
  };
  const moveTo = (v: number, turnOn: boolean) => onChange({ offset: snap ? snapTo(v, snap) : v, ...(turnOn ? { on: true } : {}) });
  const side = () => (!ready || !row.on ? onToggle(true) : onChange({ flip: !row.flip }));
  const state = !row.on ? 'is off' : row.flip ? `keeps the side above ${row.offset} mm` : `keeps the side below ${row.offset} mm`;
  return (
    <div
      className={`axis-row ${row.on && ready ? 'on' : ''} ${keys ? 'keys' : ''}`}
      onPointerDownCapture={() => setState({ planeFocus: id })}
      data-help-title={`${name} plane`}
      data-help-text={`${about}. The tick box switches it on or off; the side button chooses which side is kept; ‹ › move it ${snap ? `one snap step (${snap} mm)` : '1 mm'} (Shift: ten times as far), the slider drags it, and the field is its position in mm. The arrow keys on the keyboard move the underlined plane the same way (↑ → forwards, ↓ ← back; click a row to choose it). Any combination of the five planes works together.`}
    >
      <input type="checkbox" className="axis-on" checked={row.on && ready} onChange={(e) => onToggle(e.target.checked)} title={`${name} plane on / off`} aria-label={`${name} plane on`} />
      {action ? (
        <button className={`mini axis-name axis-act ${action.active ? 'primary' : ''}`} onClick={action.run} title={action.title}>
          {name}
        </button>
      ) : (
        <span className="axis-name">{name}:</span>
      )}
      <button className="side-btn" onClick={side} title={`${name} plane ${state}. Click: ${row.on && ready ? 'keep the other side' : 'switch it on'}`}>
        <SideIcon row={{ ...row, on: row.on && ready }} />
      </button>
      <button className="step-btn" disabled={!ready} onClick={(e) => step(-1, e.shiftKey)} title={`−${unit} mm (Shift: −${unit * 10} mm)`}>
        ‹
      </button>
      <Slider value={row.offset} min={range.min} max={range.max} step={span / 1000 || 0.01} onChange={(offset) => ready && moveTo(clamp(offset), true)} />
      <button className="step-btn" disabled={!ready} onClick={(e) => step(1, e.shiftKey)} title={`+${unit} mm (Shift: +${unit * 10} mm)`}>
        ›
      </button>
      <NumberField value={row.offset} disabled={!ready} onChange={(offset) => moveTo(offset, false)} precision={2} width={70} />
      <span className="axis-unit">mm</span>
    </div>
  );
}

/** One plane: X / Y / Z or a free direction, with tilt angles, position and side. */
export function PlaneControls({ value, onChange, parts }: { value: PlaneSettings; onChange: (p: PlaneSettings) => void; parts: Part[] }) {
  const n = planeNormal({ ...value, flip: false });
  const range = useMemo(() => {
    const b = approxSceneBounds(parts);
    if (b.isEmpty()) return { min: -100, max: 100 };
    let min = Infinity, max = -Infinity;
    for (const x of [b.min.x, b.max.x])
      for (const y of [b.min.y, b.max.y])
        for (const z of [b.min.z, b.max.z]) {
          const d = new Vector3(x, y, z).dot(new Vector3(...n));
          min = Math.min(min, d);
          max = Math.max(max, d);
        }
    const pad = (max - min) * 0.02 + 0.01;
    return { min: min - pad, max: max + pad };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parts, n[0], n[1], n[2]]);
  const set = (patch: Partial<PlaneSettings>) => onChange({ ...value, ...patch });
  const span = range.max - range.min;
  const tiltAxes = TILT_AXES[value.axis];
  // tilting pivots the plane about the point where it currently crosses the parts' centre line
  const setTilt = (patch: Partial<PlaneSettings>) => {
    const b = approxSceneBounds(parts);
    const c = b.isEmpty() ? new Vector3() : b.getCenter(new Vector3());
    const old = new Vector3(...n);
    const pivot = c.clone().addScaledVector(old, value.offset - c.dot(old));
    const next = { ...value, ...patch };
    const nn = new Vector3(...planeNormal({ ...next, flip: false }));
    onChange({ ...next, offset: Math.round(pivot.dot(nn) * 1000) / 1000 });
  };
  return (
    <>
      <Row label="Normal">
        <Segmented
          value={value.axis}
          onChange={(axis) => {
            // keep the plane through the middle of the parts when switching axis
            const nn = planeNormal({ ...value, axis, flip: false });
            const b = approxSceneBounds(parts);
            const c = b.isEmpty() ? new Vector3() : b.getCenter(new Vector3());
            set({ axis, offset: Math.round(c.dot(new Vector3(...nn)) * 100) / 100 });
          }}
          options={[
            { value: 'x', label: 'X' },
            { value: 'y', label: 'Y' },
            { value: 'z', label: 'Z' },
            { value: 'free', label: 'Free' },
          ]}
        />
      </Row>
      {value.axis === 'free' && (
        <>
          <Row label="Azimuth">
            <Slider value={value.azimuth} min={-180} max={180} step={1} onChange={(azimuth) => set({ azimuth })} />
            <NumberField value={value.azimuth} onChange={(azimuth) => set({ azimuth })} suffix="°" width={74} />
          </Row>
          <Row label="Elevation">
            <Slider value={value.elevation} min={-90} max={90} step={1} onChange={(elevation) => set({ elevation })} />
            <NumberField value={value.elevation} onChange={(elevation) => set({ elevation })} suffix="°" width={74} />
          </Row>
        </>
      )}
      {tiltAxes && (
        <>
          <Row label={`Tilt about ${tiltAxes[0]}`}>
            <Slider value={value.tiltA ?? 0} min={-90} max={90} step={1} onChange={(tiltA) => setTilt({ tiltA })} />
            <NumberField value={value.tiltA ?? 0} min={-180} max={180} onChange={(tiltA) => setTilt({ tiltA })} suffix="°" width={74} />
          </Row>
          <Row label={`Tilt about ${tiltAxes[1]}`}>
            <Slider value={value.tiltB ?? 0} min={-90} max={90} step={1} onChange={(tiltB) => setTilt({ tiltB })} />
            <NumberField value={value.tiltB ?? 0} min={-180} max={180} onChange={(tiltB) => setTilt({ tiltB })} suffix="°" width={74} />
          </Row>
          {((value.tiltA ?? 0) !== 0 || (value.tiltB ?? 0) !== 0) && (
            <Row>
              <button className="mini" onClick={() => setTilt({ tiltA: 0, tiltB: 0 })}>
                Reset angle
              </button>
            </Row>
          )}
        </>
      )}
      <Row label="Position">
        <Slider value={value.offset} min={range.min} max={range.max} step={span / 1000 || 0.01} onChange={(offset) => set({ offset })} />
        <NumberField value={value.offset} onChange={(offset) => set({ offset })} suffix="mm" precision={2} width={90} />
      </Row>
      <Row>
        <Check checked={value.flip} onChange={(flip) => set({ flip })}>
          Flip side
        </Check>
      </Row>
    </>
  );
}

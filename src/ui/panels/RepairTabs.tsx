import { useEffect } from 'react';
import { Check, Hint, NumberField, Row, Section, Segmented } from '../controls';
import { getState, setState, useStore } from '../../state/store';
import {
  booleanOperands, checkIntersections, clearAlignPairs, clearPick, flipAllNormals, removeAlignPair, setAlignPair, flipPickedFaces, mergeSelectedParts, previewAlign, previewBoolean,
  previewMakeSolid, previewRemoveOverlaps, previewStitch, previewUnifyShells, splitShellsToParts, startPick, unifyNormals,
} from '../../state/repairActions';
import type { FaceSelection, Part, PickSlot, ToolSettings } from '../../state/types';
import { addSinglePropNow, clearPointPick, startPointPick, worldPoint } from '../../state/featureActions';
import { live } from '../../state/livePreview';

type Key = { [K in keyof ToolSettings]: ToolSettings[K] extends object ? K : never }[keyof ToolSettings];
export function useSetting<K extends Key>(k: K) {
  const v = useStore((s) => s.settings[k]);
  const set = (patch: Partial<ToolSettings[K]>) =>
    setState({ settings: { ...getState().settings, [k]: { ...(getState().settings[k] as object), ...patch } }, preview: null });
  return [v, set] as const;
}

/** Button that arms a face pick, plus what was picked. */
export function PickButton({ slot, label, multi = false }: { slot: Exclude<PickSlot, 'primary'>; label: string; multi?: boolean }) {
  const armed = useStore((s) => s.pickMode === 'face' && s.pickSlot === slot);
  const pick = useStore((s) => s.facePicks[slot]);
  const part = useStore((s) => (pick ? s.parts.find((p) => p.id === pick.partId) : undefined));
  const stale = pick && part && part.mesh !== pick.mesh;
  return (
    <div className="pick-row">
      <button className={`btn ${armed ? 'primary' : ''}`} onClick={() => startPick(slot)}>
        {armed ? (multi ? 'Click faces… (click here to finish)' : 'Click a face…') : label}
      </button>
      <span className="muted small">
        {pick && part && !stale ? `${part.name} · ${pick.tris.length} tris · ${pick.area.toFixed(1)} mm²${pick.marked ? ' · from the Mark row' : ''}` : stale ? 'part changed: pick again' : 'not picked'}
      </span>
      {pick && (
        <button className="mini" onClick={() => clearPick(slot)}>
          Clear
        </button>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ Fix tab extras

export function FixExtras({ part }: { part: Part }) {
  const preview = useStore((s) => s.preview);
  const ix = useStore((s) => s.intersections[part.id]);
  const inter = ix && ix.mesh === part.mesh ? ix.report : null;
  const [stitch, setStitch] = useSetting('stitch');
  const [normals, setNormals] = useSetting('normals');
  const busy = !!preview || part.locked;
  return (
    <>
      <Section title="Stitch triangles">
        <Row label="Tolerance">
          <NumberField value={stitch.tolerance} min={0} step={0.01} precision={4} suffix="mm" title="0 = automatic (0.01% of part size)" onChange={(tolerance) => setStitch({ tolerance })} />
        </Row>
        <button className="btn wide" disabled={busy} onClick={() => live(previewStitch)}>
          Stitch cracks…
        </button>
        <Hint>Merges open-edge vertices closer than the tolerance and splits edges at T-junctions, closing cracks between triangles.</Hint>
      </Section>

      <Section
        title="Overlapping triangles"
        actions={
          <button className="mini" onClick={() => checkIntersections(part.id)}>
            {inter ? 'Re-check' : 'Check'}
          </button>
        }
      >
        {inter ? (
          <dl className="info">
            <dt>
              <i className="dot" style={{ background: '#ff7a1a' }} />
              Self-intersecting
            </dt>
            <dd className={inter.intersecting.length ? 'warn' : 'okc'}>{inter.intersecting.length.toLocaleString()}</dd>
            <dt>
              <i className="dot" style={{ background: '#22d3ee' }} />
              Overlapping (coplanar)
            </dt>
            <dd className={inter.overlapping.length ? 'warn' : 'okc'}>{inter.overlapping.length.toLocaleString()}</dd>
          </dl>
        ) : (
          <Hint>Finds triangles that cross each other or lie on top of each other (doubled surfaces).</Hint>
        )}
        {inter?.truncated && <Hint>Stopped after 500,000 pairs; results are partial.</Hint>}
        <button className="btn wide" disabled={busy} onClick={previewRemoveOverlaps}>
          Remove overlapping triangles…
        </button>
        <Hint>For crossing shells use Boolean → Unify shells or Make solid.</Hint>
      </Section>

      <Section title="Surface normals">
        <Check checked={normals.show} onChange={(show) => setNormals({ show })}>
          Show normal arrows
        </Check>
        {normals.show && (
          <div className="color-row">
            <label title="Arrows on correctly oriented triangles (pointing out of the part)">
              <input type="color" value={normals.outColor} onChange={(e) => setNormals({ outColor: e.target.value })} /> Outward
            </label>
            <label title="Arrows on inverted triangles (pointing into the part); needs the analysis above">
              <input type="color" value={normals.inColor} onChange={(e) => setNormals({ inColor: e.target.value })} /> Inward
            </label>
          </div>
        )}
        <Check checked={normals.orientation} onChange={(orientation) => setNormals({ orientation })}>
          Colour triangles by orientation
        </Check>
        {normals.orientation && (
          <div className="color-row">
            <label title="Front side of triangles: correctly oriented surfaces seen from outside">
              <input type="color" value={normals.frontColor} onChange={(e) => setNormals({ frontColor: e.target.value })} /> Normal
            </label>
            <label title="Back side of triangles: inverted triangles seen from outside">
              <input type="color" value={normals.backColor} onChange={(e) => setNormals({ backColor: e.target.value })} /> Inverted
            </label>
          </div>
        )}
        <div className="btn-grid two">
          <button className="btn" disabled={part.locked} onClick={unifyNormals} title="Make winding consistent and outward-facing">
            Unify outward
          </button>
          <button className="btn" disabled={part.locked} onClick={flipAllNormals}>
            Flip all
          </button>
        </div>
        <PickButton slot="flip" label="Pick faces to flip" />
        <button className="btn wide" disabled={part.locked} onClick={flipPickedFaces}>
          Flip picked faces
        </button>
        <Hint>
          Inverted triangles show their back side from outside, so they take the “Inverted” colour (red tint when orientation colours are off). Inward arrows
          use the flipped-triangle result of the analysis.
        </Hint>
      </Section>
    </>
  );
}

// ------------------------------------------------------------------ Boolean operations

/** Boolean operations between parts, and splitting / unifying the shells of one part. */
export function BooleanPanel({ parts }: { parts: Part[] }) {
  const preview = useStore((s) => s.preview);
  useStore((s) => s.selection);
  const [solid, setSolid] = useSetting('solid');
  const [bool, setBool] = useSetting('boolean');
  const single = parts.length === 1 ? parts[0] : null;
  const ops = booleanOperands();
  return (
    <>
      <Section title="Boolean">
        <Row label="Operation">
          <Segmented
            value={bool.op}
            onChange={(op) => setBool({ op })}
            options={[
              { value: 'union', label: 'Union' },
              { value: 'subtract', label: 'Subtract' },
              { value: 'intersect', label: 'Intersect' },
            ]}
          />
        </Row>
        {ops.length >= 2 ? (
          <ol className="operand-list">
            {ops.map((p, i) => (
              <li key={p.id}>
                <i className="dot" style={{ background: p.color }} /> {p.name} {i === 0 && <span className="muted">(base)</span>}
              </li>
            ))}
          </ol>
        ) : (
          <Hint>Ctrl-click two or more parts. The first one you select is the base (subtract removes the others from it).</Hint>
        )}
        <button className="btn primary wide" disabled={ops.length < 2 || !!preview} onClick={() => live(previewBoolean)}>
          Preview boolean
        </button>
        <button className="btn wide" disabled={ops.length < 2} onClick={mergeSelectedParts} title="Combine into one part without a boolean; shells stay separate">
          Merge into one part (no boolean)
        </button>
      </Section>
      <Section title="Shells of one part">
        {!single && <Hint>Select one part.</Hint>}
        <button className="btn wide" disabled={!single || single.locked || !!preview} onClick={splitShellsToParts}>
          Split shells into parts
        </button>
        <button className="btn wide" disabled={!single || single.locked || !!preview} onClick={previewUnifyShells}>
          Unify shells (exact boolean)…
        </button>
        <Hint>Merges overlapping shells into one solid. Needs every shell to be closed.</Hint>
        <Row label="Voxel size">
          <NumberField value={solid.voxelSize} min={0} step={0.05} precision={3} suffix="mm" title="0 = automatic" onChange={(voxelSize) => setSolid({ voxelSize })} />
        </Row>
        <button className="btn wide" disabled={!single || single.locked || !!preview} onClick={previewMakeSolid}>
          Make solid (voxel remesh)…
        </button>
        <Hint>Rebuilds a clean watertight solid from overlapping, self-intersecting or leaky shells. Detail below the voxel size is smoothed.</Hint>
      </Section>
    </>
  );
}

// ------------------------------------------------------------------ Align tab

export function AlignTab() {
  const preview = useStore((s) => s.preview);
  const [align, setAlign] = useSetting('align');
  const pairs = useStore((s) => s.alignPairs);
  const parts = useStore((s) => s.parts);
  const armed = useStore((s) => (s.pickMode === 'face' ? s.pickSlot : null));
  const name = (f?: FaceSelection) => {
    if (!f) return null;
    const p = parts.find((x) => x.id === f.partId);
    if (!p || p.mesh !== f.mesh) return <span className="bad">part changed</span>;
    return `${p.name} · ${f.area.toFixed(1)} mm²`;
  };
  const nSrc = pairs.filter((p) => p.src).length, nTgt = pairs.filter((p) => p.tgt).length;
  const pickBtn = (slot: 'alignSource' | 'alignTarget', label: string, n: number) => (
    <button className={`btn ${armed === slot ? 'primary' : ''}`} onClick={() => startPick(slot)} title="Click faces in the view, one after the other; click a picked face again to take it out">
      {armed === slot ? `Picking${n ? ` (${n})` : ''}… done` : `${label}${n ? ` (${n})` : ''}`}
    </button>
  );
  return (
    <Section title="Align by faces">
      <div className="btn-grid two">
        {pickBtn('alignSource', '1. Faces to move', nSrc)}
        {pickBtn('alignTarget', '2. Target faces', nTgt)}
      </div>
      {pairs.length > 0 && (
        <ol className="align-pairs">
          {pairs.map((p, i) => (
            <li key={i} className={p.src && p.tgt ? '' : 'incomplete'}>
              <div className="align-pair-faces">
                <span className="align-src">{name(p.src) ?? <em className="muted">face to move…</em>}</span>
                <span className="muted">→</span>
                <span className="align-tgt">{name(p.tgt) ?? <em className="muted">target face…</em>}</span>
              </div>
              <div className="align-pair-opts">
                <Segmented
                  value={p.mode}
                  onChange={(mode) => setAlignPair(i, { mode })}
                  options={[
                    { value: 'auto', label: 'Auto', title: 'Mate or flush, whichever fits with the other pairs (and puts the faces nearest each other)' },
                    { value: 'mate', label: 'Mate', title: 'The faces touch, facing each other' },
                    { value: 'flush', label: 'Flush', title: 'The faces in one plane, facing the same way' },
                  ]}
                />
                <NumberField value={p.offset} step={0.1} suffix="mm" width={74} title="Gap between the faces (along the target face's normal)" onChange={(offset) => setAlignPair(i, { offset })} />
                <button className="mini" onClick={() => removeAlignPair(i)} title="Remove this pair">
                  ✕
                </button>
              </div>
            </li>
          ))}
        </ol>
      )}
      {nSrc !== nTgt && pairs.length > 0 && (
        <Hint>
          {nSrc > nTgt ? `Pick ${nSrc - nTgt} more target face${nSrc - nTgt > 1 ? 's' : ''}` : `Pick ${nTgt - nSrc} more face${nTgt - nSrc > 1 ? 's' : ''} to move`}: the n-th face to move goes to the n-th target.
        </Hint>
      )}
      <Row label="New pairs">
        <Segmented
          value={align.mode}
          onChange={(mode) => setAlign({ mode })}
          options={[
            { value: 'auto', label: 'Auto', title: 'New pairs: mate or flush, whichever fits' },
            { value: 'mate', label: 'Mate', title: 'New pairs: the faces touch, facing each other' },
            { value: 'flush', label: 'Flush', title: 'New pairs: the faces in one plane, facing the same way' },
          ]}
        />
      </Row>
      <Check checked={align.center} onChange={(center) => setAlign({ center })}>
        Line the faces up (where the planes leave the part free: by the face centres, or a single face's shape)
      </Check>
      <div className="btn-grid two">
        <button className="btn primary" disabled={!!preview || !pairs.some((p) => p.src && p.tgt)} onClick={() => live(previewAlign)}>
          Preview alignment
        </button>
        <button className="btn" disabled={!pairs.length} onClick={clearAlignPairs}>
          Clear pairs
        </button>
      </div>
      <Hint>
        Pick the faces on the part to move, then the target faces on the other parts in the same order: face 1 goes to target 1, face 2 to target 2…
        The first pair counts most (it sets the direction), the second turns the part about it, the third fixes the rest: three pairs of faces at angles to
        each other place the part fully. The preview tells how well each pair fits. Only the position and rotation of the part change.
      </Hint>
    </Section>
  );
}

// ------------------------------------------------------------------ Props tab


/**
 * Props: picking starts as soon as the tab is open and goes on by itself — start point → end point (single) or
 * start face → target face (array) — and the preview follows the second pick. Shown here: what is picked so far.
 */
function PropPicks({ single }: { single: boolean }) {
  const pickMode = useStore((s) => s.pickMode);
  const pointSlot = useStore((s) => s.pointSlot);
  const pickSlot = useStore((s) => s.pickSlot);
  const pts = useStore((s) => s.pointPicks);
  const faces = useStore((s) => s.facePicks);
  const parts = useStore((s) => s.parts);
  const preview = useStore((s) => s.preview);
  // arm the next pick (when nothing else is being picked)
  useEffect(() => {
    const s = getState();
    // another tool's pick, or a preview open: leave it
    const propsPick = (s.pickMode === 'point' && (s.pointSlot === 'propStart' || s.pointSlot === 'propEnd')) || (s.pickMode === 'face' && (s.pickSlot === 'propsA' || s.pickSlot === 'propsB'));
    if ((s.pickMode && !propsPick) || s.preview) return;
    if (propsPick) setState({ pickMode: null });
    if (single) {
      if (!s.pointPicks.propStart) startPointPick('propStart');
    } else if (!s.facePicks.propsA) startPick('propsA');
    else if (!s.facePicks.propsB) startPick('propsB');
  }, [single]);
  useEffect(
    () => () => {
      const s = getState();
      if ((s.pickMode === 'point' && (s.pointSlot === 'propStart' || s.pointSlot === 'propEnd')) || (s.pickMode === 'face' && (s.pickSlot === 'propsA' || s.pickSlot === 'propsB')))
        setState({ pickMode: null });
    },
    [],
  );
  const pointText = (slot: 'propStart' | 'propEnd') => {
    const w = worldPoint(pts[slot]);
    return w ? `${w.part.name} · ${w.point.map((v) => v.toFixed(1)).join(', ')}` : null;
  };
  const faceText = (slot: 'propsA' | 'propsB') => {
    const f = faces[slot];
    const p = f && parts.find((x) => x.id === f.partId);
    return f && p && p.mesh === f.mesh ? `${p.name} · ${f.area.toFixed(1)} mm²` : null;
  };
  const rows = single
    ? [
        { label: 'Start point', text: pointText('propStart'), now: pickMode === 'point' && pointSlot === 'propStart' },
        { label: 'End point (optional)', text: pointText('propEnd'), now: pickMode === 'point' && pointSlot === 'propEnd' },
      ]
    : [
        { label: 'Start face', text: faceText('propsA'), now: pickMode === 'face' && pickSlot === 'propsA' },
        { label: 'Target face / shell', text: faceText('propsB'), now: pickMode === 'face' && pickSlot === 'propsB' },
      ];
  const again = () => {
    if (single) {
      clearPointPick('propStart');
      clearPointPick('propEnd');
      startPointPick('propStart');
    } else {
      clearPick('propsA');
      clearPick('propsB');
      startPick('propsA');
    }
  };
  return (
    <>
      <ol className="pick-steps">
        {rows.map((r) => (
          <li key={r.label} className={r.now ? 'now' : r.text ? 'done' : ''}>
            <span>{r.label}</span>
            <em className="muted small">{r.text ?? (r.now ? 'click it in the view…' : '-')}</em>
          </li>
        ))}
      </ol>
      <button className="btn wide" disabled={!!preview} onClick={again}>
        Pick again
      </button>
      <Hint>
        {single
          ? 'Click the start point on a part, then the end point: the prop is added at once (Ctrl+Z takes it back) and the next one can be picked. Set the shape and size first.'
          : 'Click the start face, then the target face (or shell): the props are added at once (Ctrl+Z takes them back). Set the shape, size and spacing first.'}
      </Hint>
    </>
  );
}

export function PropsTab() {
  const preview = useStore((s) => s.preview);
  const hasStart = useStore((s) => !!s.pointPicks.propStart);
  const hasEnd = useStore((s) => !!s.pointPicks.propEnd);
  const [props, setProps] = useSetting('props');
  const single = props.mode === 'single';
  return (
    <Section title={single ? 'Single prop' : 'Props between faces / shells'}>
      <Row label="Mode">
        <Segmented
          value={props.mode}
          onChange={(mode) => setProps({ mode })}
          options={[
            { value: 'single', label: 'Single (point)' },
            { value: 'array', label: 'Array (faces)' },
          ]}
        />
      </Row>
      <PropPicks single={single} />
      <Row label="Shape">
        <Segmented
          value={props.shape ?? 'circle'}
          onChange={(shape) => setProps({ shape })}
          options={[
            { value: 'circle', label: 'Circle' },
            { value: 'square', label: 'Square' },
            { value: 'hexagon', label: 'Hexagon' },
            { value: 'triangle', label: 'Triangle' },
          ]}
        />
      </Row>
      <Row label={props.shape && props.shape !== 'circle' ? 'Width' : 'Diameter'}>
        <NumberField value={props.diameter} min={0.2} step={0.5} suffix="mm" title="Width across flats (the shape fits around a circle of this diameter)" onChange={(diameter) => setProps({ diameter })} />
      </Row>
      <Check checked={!!props.thinEnds} onChange={(thinEnds) => setProps({ thinEnds })}>
        Thinner start and end points
      </Check>
      {props.thinEnds && (
        <>
          <Row label="End width">
            <NumberField value={props.tipDiameter ?? props.diameter / 2} min={0.1} max={props.diameter} step={0.25} suffix="mm" title="Width of the prop where it touches the part" onChange={(tipDiameter) => setProps({ tipDiameter })} />
          </Row>
          <Row label="End length">
            <NumberField value={props.tipLength ?? 0.5} min={0} step={0.25} suffix="mm" title="Length of each thin end outside the surface (the embedded part is thin too)" onChange={(tipLength) => setProps({ tipLength })} />
          </Row>
          {single && (
            <Check checked={props.thinCrossings !== false} onChange={(thinCrossings) => setProps({ thinCrossings })}>
              Thin at every surface in between
            </Check>
          )}
          <Check checked={!!props.filletTips} onChange={(filletTips) => setProps({ filletTips })}>
            Fillet where thin meets thick
          </Check>
          {props.filletTips && (
            <Row label="Fillet radius">
              <NumberField value={props.tipFillet ?? 0.5} min={0.05} step={0.1} suffix="mm" title="Radius of the rounded shoulder between the full width and the thin section (never more than the step between the two widths)" onChange={(tipFillet) => setProps({ tipFillet })} />
            </Row>
          )}
          <Hint>
            The prop narrows to the end width where it meets the part, so it breaks off cleanly.
            {single && ' Between two picked points it also narrows wherever it enters or leaves a surface on the way (walls, ribs, other parts).'}
          </Hint>
        </>
      )}
      {!single && (
        <>
          <Row label="Spacing">
            <NumberField value={props.spacing} min={0.5} step={1} suffix="mm" title="Centre-to-centre distance" onChange={(spacing) => setProps({ spacing })} />
          </Row>
          <Row label="Border margin">
            <NumberField value={props.margin} min={0} step={0.5} suffix="mm" onChange={(margin) => setProps({ margin })} />
          </Row>
        </>
      )}
      <Row label="Embed depth">
        <NumberField value={props.embed} min={0} step={0.1} suffix="mm" title="How far each prop sinks into the faces" onChange={(embed) => setProps({ embed })} />
      </Row>
      <Check checked={props.merge} onChange={(merge) => setProps({ merge })}>
        Merge prop(s) and parts into one solid
      </Check>
      {single && hasStart && !hasEnd && (
        <button className="btn wide" disabled={!!preview} onClick={() => void addSinglePropNow()} title="A prop from the start point along the surface normal, to the first surface it meets">
          Add prop here (no end point)
        </button>
      )}
      {!single && (
        <Hint>
          Props are laid out on a grid over the start face and run along its normal to the first surface hit. Pick both faces on the same part to
          prop between two of its shells.
        </Hint>
      )}
    </Section>
  );
}

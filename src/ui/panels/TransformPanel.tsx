import { useKeys } from '../keymap';
import { Icon } from '../icons';
import { SnapControls } from '../SnapControls';
import { Check, Hint, NumberField, Row, Section, Segmented, VecRow } from '../controls';
import { getState, setState, updateParts, useStore } from '../../state/store';
import { centerOnOrigin, dropToBed, mirrorParts, rotatePartsTogether, scalePartsTogether, setRotationLock } from '../../state/actions';
import { alignToReference, arrangeOnBed, arrayParts, autoArrange, mirrorCopies } from '../../state/featureActions';
import { localBounds, worldBounds } from '../../state/math';
import type { Part, Transform } from '../../state/types';
import type { Vec3 } from '../../geometry';
import { useMemo, useState } from 'react';
import { Vector3 } from 'three';

export function TransformPanel({ parts }: { parts: Part[] }) {
  const tip = useKeys();
  const pickMode = useStore((s) => s.pickMode);
  const gizmo = useStore((s) => s.gizmo);
  const arr = useStore((s) => s.settings.arrange);
  const al = useStore((s) => s.settings.align2);
  // select raw state; deriving a new array inside the selector would re-render forever
  const selection = useStore((s) => s.selection);
  const allParts = useStore((s) => s.parts);
  const selOrder = selection.map((id) => allParts.find((p) => p.id === id)?.name ?? '');
  const setAl = (patch: Partial<typeof al>) => setState({ settings: { ...getState().settings, align2: { ...getState().settings.align2, ...patch } } });
  const setArr = (patch: Partial<typeof arr>) => setState({ settings: { ...getState().settings, arrange: { ...getState().settings.arrange, ...patch } } });
  const [uniform, setUniform] = useState(true);
  // typed positions: absolute (where the part is: X, Y of its origin, Z of its bottom) or relative (move by)
  const [moveModeSet, setMoveMode] = useState<'absolute' | 'relative'>('absolute');
  // the relative fields go back to 0 after every move
  const [moves, setMoves] = useState(0);
  // several parts: each scales where it stands, or the whole group scales about its centre
  const [scaleAbout, setScaleAbout] = useState<'own' | 'group'>('own');
  const editable = parts.filter((p) => !p.locked);
  const single = parts.length === 1 ? parts[0] : null;
  // several parts move and turn together: the selected ones, or every part when none is selected
  const targets = parts.length ? editable : allParts.filter((p) => !p.locked && p.visible);
  const together = !single && targets.length > 0;
  const moveMode = single ? moveModeSet : 'relative';
  const disabled = !targets.length;

  const setT = (label: string, patch: (t: Transform, p: Part) => Partial<Transform>) =>
    updateParts(label, targets.map((p) => p.id), (p) => ({ ...p, transform: { ...p.transform, ...patch(p.transform, p) } }));

  // the position is shown (and typed) as the corners of the part's box, not its origin: the
  // offsets from the origin to the lowest (start) and highest (end) corner
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const cornerOffset = useMemo(() => {
    if (!single) return null;
    const b = worldBounds(single);
    const o = single.transform.position;
    return { min: [b.min.x - o[0], b.min.y - o[1], b.min.z - o[2]], max: [b.max.x - o[0], b.max.y - o[1], b.max.z - o[2]] };
  }, [single?.mesh, single?.transform.rotation.join(), single?.transform.scale.join()]);
  const cornerField = (end: 'min' | 'max', i: number) => {
    const off = cornerOffset ? cornerOffset[end][i] : 0;
    return (
      <NumberField
        key={`abs-${end}${i}`}
        label={'XYZ'[i]}
        value={single ? single.transform.position[i] + off : 0}
        disabled={!single || single.locked}
        step={1}
        title={`${end === 'min' ? 'Start' : 'End'} of the part along ${'XYZ'[i]} (mm): its ${end === 'min' ? 'lowest' : 'highest'} point on that axis${end === 'min' && i === 2 ? '; 0 = standing on the bed' : ''}. Typing a value moves the part`}
        onChange={(v) =>
          setT('Move', (t) => {
            const a = [...t.position] as Vec3;
            a[i] = v - off;
            return { position: a };
          })
        }
      />
    );
  };
  const positionField = (i: number) =>
    moveMode === 'relative' ? (
      <NumberField
        key={`rel${i}-${moves}`}
        label={'XYZ'[i]}
        value={0}
        disabled={disabled}
        step={1}
        title={`Move ${parts.length ? `the selected part${targets.length > 1 ? 's' : ''}` : 'all parts'} this far along ${'XYZ'[i]} (mm)`}
        onChange={(v) => {
          setT('Move', (t) => {
            const a = [...t.position] as Vec3;
            a[i] += v;
            return { position: a };
          });
          setMoves((n) => n + 1);
        }}
      />
    ) : (
      cornerField('min', i)
    );

  const axisField = (key: 'position' | 'rotation', i: number, suffix: string, step: number) => (
    <NumberField
      key={key + i}
      label={'XYZ'[i]}
      value={single ? single.transform[key][i] : 0}
      disabled={!single || single.locked || (key === 'rotation' && !!single.lockRotation)}
      step={step}
      suffix={suffix}
      onChange={(v) =>
        setT(key === 'position' ? 'Move' : 'Rotate', (t) => {
          const a = [...t[key]] as Vec3;
          a[i] = v;
          return { [key]: a };
        })
      }
    />
  );

  // size as it stands in the scene: the world bounding box, after rotation and scale
  const rotKey = single ? single.transform.rotation.join() : '';
  const scaleKey = single ? single.transform.scale.join() : '';
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const sz = useMemo(() => (single ? worldBounds(single).getSize(new Vector3()) : null), [single?.mesh, rotKey, scaleKey]);
  const local = single ? localBounds(single.mesh).getSize(new Vector3()) : null;
  const rotated = !!single && single.transform.rotation.some((r) => Math.abs(r) > 1e-9);

  const tab = useStore((s) => s.transformTab ?? 'arrange');
  // what the parts turn about: their own centres, the centre of them all, or a picked vertex
  const about = useStore((s) => s.rotateAbout ?? 'own');
  const pivot = useStore((s) => s.rotatePoint);
  const aboutArg = about === 'point' ? pivot ?? 'own' : about;
  const aboutText = about === 'point' && pivot ? 'about the picked vertex' : about === 'group' ? 'about the centre of them all' : 'each about its own centre';
  const scaleMany = (
        <>
          <VecRow label="Scale by (%)">
            {(uniform ? [0] : [0, 1, 2]).map((i) => (
              <NumberField
                key={`scl${i}-${moves}`}
                label={uniform ? 'All' : 'XYZ'[i]}
                value={100}
                min={0.01}
                step={1}
                title={`Scale ${parts.length ? 'the selected parts' : 'all parts'} to this percentage of their present size${uniform ? '' : ` along each part's own ${'XYZ'[i]}`}: 100 leaves them as they are, 50 halves them, 200 doubles them`}
                onChange={(v) => {
                  const f = v / 100;
                  scalePartsTogether(targets.map((p) => p.id), uniform ? [f, f, f] : ([0, 1, 2].map((a) => (a === i ? f : 1)) as Vec3), scaleAbout);
                  setMoves((n) => n + 1);
                }}
              />
            ))}
          </VecRow>
          <Row label="Scale about">
            <Segmented
              value={scaleAbout}
              onChange={setScaleAbout}
              options={[
                { value: 'own', label: 'Own centre', title: 'Every part grows or shrinks where it stands; the distances between their centres stay' },
                { value: 'group', label: 'Common centre', title: 'The parts scale as one group about the centre of them all: the gaps between them scale too' },
              ]}
            />
          </Row>
          <Row>
            <Check checked={uniform} onChange={setUniform}>
              Uniform scale
            </Check>
            <button
              className="mini"
              onClick={() => setT('Reset scale', () => ({ scale: [1, 1, 1] }))}
              title="Put every one of these parts back to its original size (100 %)"
            >
              Reset scale
            </button>
          </Row>
          <Hint>
            Type a percentage and press Enter: {parts.length ? `the ${targets.length} selected parts` : `all ${targets.length} parts`} are scaled by it in one step (one undo), then the field goes back to 100.
          </Hint>
        </>
  );
  const scaleOne = single && (
        <>
          <VecRow label="Scale (%)">
            {[0, 1, 2].map((i) => (
              <NumberField
                key={'s' + i}
                label={'XYZ'[i]}
                value={single.transform.scale[i] * 100}
                disabled={single.locked}
                min={0.01}
                step={1}
                onChange={(v) =>
                  setT('Scale', (t) => {
                    const f = v / 100;
                    if (uniform) {
                      const k = f / t.scale[i];
                      return { scale: t.scale.map((s) => s * k) as Vec3 };
                    }
                    const s = [...t.scale] as Vec3;
                    s[i] = f;
                    return { scale: s };
                  })
                }
              />
            ))}
          </VecRow>
          {sz && (
            <VecRow label="Size (mm)">
              {(['x', 'y', 'z'] as const).map((k, i) => (
                <NumberField
                  key={'d' + k}
                  label={'XYZ'[i]}
                  value={sz[k]}
                  disabled={single.locked || sz[k] === 0}
                  min={0.001}
                  precision={2}
                  title={rotated ? 'Size along the world axis (the part is rotated): typing a size scales the part uniformly' : undefined}
                  onChange={(v) =>
                    setT('Scale', (t) => {
                      // a rotated part cannot be stretched along a world axis: scale it as a whole
                      if (rotated || !local || local[k] === 0) {
                        const r = v / sz[k];
                        return { scale: t.scale.map((sc) => sc * r) as Vec3 };
                      }
                      const f = v / local[k];
                      if (uniform) {
                        const r = f / t.scale[i];
                        return { scale: t.scale.map((s) => s * r) as Vec3 };
                      }
                      const s = [...t.scale] as Vec3;
                      s[i] = f;
                      return { scale: s };
                    })
                  }
                />
              ))}
            </VecRow>
          )}
          <Row>
            <Check checked={uniform} onChange={setUniform}>
              Uniform scale
            </Check>
            <button className="mini" disabled={single.locked} onClick={() => setT('Reset scale', () => ({ scale: [1, 1, 1] }))}>
              Reset scale
            </button>
            <button className="mini" disabled={single.locked || !!single.lockRotation} onClick={() => setT('Reset rotation', () => ({ rotation: [0, 0, 0] }))}>
              Reset rotation
            </button>
          </Row>
        </>
  );
  return (
    <>
    <div className="repair-tabs six-tabs">
      <Segmented
        value={tab}
        onChange={(transformTab) => setState({ transformTab })}
        options={[
          { value: 'arrange', label: 'Arrange', title: 'Lay the parts out on the bed without overlaps' },
          { value: 'place', label: 'Place', title: 'Move, rotate and scale; drop to bed, centre, lay flat, lock orientation' },
          { value: 'scale', label: 'Scale', title: 'Scale one part, or several parts at once, by a percentage or to a size' },
          { value: 'mirror', label: 'Mirror', title: 'Mirror the selected parts in X, Y or Z' },
          { value: 'align', label: 'Align', title: 'Align to part: line parts up with a reference part' },
          { value: 'array', label: 'Array', title: 'Copies of a part in a grid' },
        ]}
      />
    </div>
    {tab === 'place' && (
    <Section title="Transform">
      <Row label="Mouse">
        <Segmented
          value={gizmo}
          onChange={(g) => setState({ gizmo: g })}
          options={[
            { value: 'none', label: 'Cursor', title: 'Select and view parts, no handles' },
            { value: 'translate', label: 'Move gizmo' },
            { value: 'rotate', label: 'Rotate' },
            { value: 'place', label: 'Pick & place' },
          ]}
        />
      </Row>
      <SnapControls />
      {gizmo === 'place' && (
        <Hint>Drag any part with the mouse to move it on the bed. Shift-drag moves it up / down, Ctrl snaps to 1 mm (or to the Snap step when Snap is on). The selected parts show their bounding box: drag one of its corners to turn them, each about its own middle (Shift-drag tilts them, Ctrl turns in 15° steps). Right-drag rotates the view, middle-drag pans.</Hint>
      )}
      {targets.length === 0 && <Hint>Select a part to transform it.</Hint>}
      {gizmo === 'rotate' && targets.length > 0 && (
        <>
          <Row label="Rotate about">
            <Segmented
              value={about}
              onChange={(rotateAbout) => setState({ rotateAbout, pickMode: rotateAbout === 'point' && !getState().rotatePoint ? 'pivot' : null })}
              options={[
                { value: 'own', label: 'Own centre', title: 'Every part turns about its own centre and stays where it is' },
                { value: 'group', label: 'Common centre', title: 'The selected parts (or all parts, when none is selected) turn as one about the centre of them all' },
                { value: 'point', label: 'Vertex', title: 'Turn about a corner (vertex) you click on a part, instead of the centre' },
              ]}
            />
          </Row>
          {about === 'point' && (
            <>
              <button
                className={`btn wide ${pickMode === 'pivot' ? 'primary' : ''}`}
                onClick={() => setState({ pickMode: getState().pickMode === 'pivot' ? null : 'pivot' })}
                title="Click a corner (vertex) of a part in the view: the rotate handle goes there and the parts turn about it"
              >
                {pickMode === 'pivot' ? 'Click a vertex in the view…' : pivot ? 'Pick another vertex…' : 'Pick the vertex…'}
              </button>
              <Hint>
                {pivot
                  ? `Turning about the vertex at X ${pivot[0].toFixed(2)}, Y ${pivot[1].toFixed(2)}, Z ${pivot[2].toFixed(2)} mm (pink dot). The point stays where it is: pick it again after moving the part.`
                  : 'No vertex picked yet: until then the parts turn about their own centres.'}
              </Hint>
            </>
          )}
        </>
      )}
      {together && (
        <Hint>
          {parts.length ? `${targets.length} selected part${targets.length > 1 ? 's' : ''}` : `All ${targets.length} parts (none selected)`}: they move together, and turn {aboutText}. Move gizmo
          and Rotate put one handle on them; Pick &amp; place drags the selected parts together.
        </Hint>
      )}
      {single && (
        <Row label="Move">
          <Segmented
            value={moveMode}
            onChange={setMoveMode}
            options={[
              { value: 'absolute', label: 'Absolute', title: 'Type where the part goes: the start (lowest point) or the end (highest point) on each axis' },
              { value: 'relative', label: 'Relative', title: 'Type how far to move the selected parts from where they are' },
            ]}
          />
        </Row>
      )}
      {(single || together) && (
        <VecRow label={moveMode === 'relative' ? 'Move by (mm)' : 'Start (mm)'}>{[0, 1, 2].map(positionField)}</VecRow>
      )}
      {moveMode === 'absolute' && single && cornerOffset && (
        <>
          <VecRow label="End (mm)">{[0, 1, 2].map((i) => cornerField('max', i))}</VecRow>
          <VecRow label="Delta (mm)">
            {[0, 1, 2].map((i) => (
              <NumberField key={`delta${i}`} label={'XYZ'[i]} value={cornerOffset.max[i] - cornerOffset.min[i]} precision={2} disabled onChange={() => {}} title={`Size of the part along ${'XYZ'[i]}: end minus start`} />
            ))}
          </VecRow>
          <Hint>Start and end are the lowest and highest points of the part on each axis; delta is its size. Start Z is the height above the bed.</Hint>
        </>
      )}
      {(together || (single && gizmo === 'rotate' && about === 'point' && pivot && !single.locked && !single.lockRotation)) && (
        <VecRow label="Rotate by (°)">
          {[0, 1, 2].map((i) => (
            <NumberField
              key={`rot${i}-${moves}`}
              label={'XYZ'[i]}
              value={0}
              step={5}
              title={`Turn ${single ? 'the part' : parts.length ? 'the selected parts' : 'all parts'} by this angle about ${'XYZ'[i]}, ${aboutText}`}
              onChange={(v) => {
                rotatePartsTogether(targets.map((p) => p.id), i as 0 | 1 | 2, v, aboutArg);
                setMoves((n) => n + 1);
              }}
            />
          ))}
        </VecRow>
      )}
      {together && scaleMany}
      {single && (
        <>
          <VecRow label="Rotation (°)">{[0, 1, 2].map((i) => axisField('rotation', i, '', 5))}</VecRow>
          {scaleOne}
        </>
      )}
    </Section>
    )}
    {tab === 'scale' && (
    <Section title="Scale">
      {targets.length === 0 && <Hint>Select the parts to scale.</Hint>}
      {together && scaleMany}
      {scaleOne}
    </Section>
    )}
    {tab === 'mirror' && (
    <Section title="Mirror">
      {parts.length === 0 && <Hint>Select the parts to mirror.</Hint>}
      <Row label="Mirror">
        {[0, 1, 2].map((a) => (
          <button
            key={a}
            className="btn"
            disabled={arr.mirrorCopy ? parts.length === 0 : !editable.length || parts.every((p) => p.lockRotation)}
            onClick={() => (arr.mirrorCopy ? mirrorCopies(a as 0 | 1 | 2) : mirrorParts(a as 0 | 1 | 2))}
            title={`Mirror the selected part${parts.length > 1 ? 's' : ''} in ${'XYZ'[a]}`}
          >
            {'XYZ'[a]}
          </button>
        ))}
      </Row>
      <Check checked={arr.mirrorCopy} onChange={(mirrorCopy) => setArr({ mirrorCopy })}>
        Keep original (copy)
      </Check>
      <Hint>Flips the selected parts across the chosen axis, about their own centre. With "Keep original" a mirrored copy is added and the part itself stays.</Hint>
      {parts.some((p) => p.locked) && <Hint>Locked parts are not changed.</Hint>}
    </Section>
    )}
    {tab === 'place' && (
    <Section title="Place">
      {parts.length === 0 && <Hint>Select the parts to lock, drop or lay flat.</Hint>}
      {parts.length > 0 && (
        <>
          <Check
            checked={parts.every((p) => p.lockRotation)}
            onChange={(lock) => setRotationLock(parts.map((p) => p.id), lock)}
          >
            Lock orientation{parts.length > 1 ? ` (${parts.length} parts)` : ''}
          </Check>
          <LockAllButton />
          {parts.some((p) => p.lockRotation) && (
            <Hint>Locked parts keep their rotation here and in Build generation: they can only be moved in X, Y and Z.</Hint>
          )}
          <div className="btn-grid">
            <button className="btn" disabled={disabled} onClick={() => dropToBed()} title={tip('Drop to bed (B)')}>
              Drop to bed
            </button>
            <button className="btn" disabled={disabled} onClick={() => centerOnOrigin()} title={tip('Centre on origin in X/Y (Shift+C)')}>
              Centre on origin
            </button>
            <button
              className={`btn ${pickMode === 'layflat' ? 'primary' : ''}`}
              disabled={disabled || parts.every((p) => p.lockRotation)}
              onClick={() => setState({ pickMode: getState().pickMode === 'layflat' ? null : 'layflat' })}
              title={tip('Lay flat: click a face to make it the bottom (F)')}
            >
              {Icon.layflat} Lay flat…
            </button>
          </div>
          {parts.some((p) => p.locked) && <Hint>Locked parts are not changed.</Hint>}
        </>
      )}
    </Section>
    )}
    {tab === 'align' && (
    <Section title="Align to part">
      {selOrder.length < 2 ? (
        <Hint>Select the reference part, then Ctrl-click the part(s) to move.</Hint>
      ) : (
        <p className="muted small">
          Reference: <strong>{selOrder[0]}</strong> · moving: {selOrder.slice(1).join(', ')}
        </p>
      )}
      <Row label="Location">
        <Segmented
          value={al.location}
          onChange={(location) => setAl({ location })}
          options={[
            { value: 'center', label: 'Centre' },
            { value: 'left', label: 'Left' },
            { value: 'right', label: 'Right' },
            { value: 'front', label: 'Front' },
            { value: 'back', label: 'Back' },
          ]}
        />
      </Row>
      <Row label="Axis">
        <Segmented
          value={al.axis}
          onChange={(axis) => setAl({ axis })}
          options={[
            { value: 'x', label: 'X' },
            { value: 'y', label: 'Y' },
            { value: 'both', label: 'X + Y' },
          ]}
        />
      </Row>
      {al.location !== 'center' && (
        <>
          <Check checked={al.beside} onChange={(beside) => setAl({ beside })}>
            Place beside the reference (outside its {al.location} side)
          </Check>
          {al.beside && (
            <Row label="Distance to part">
              <NumberField value={al.distance} min={0} step={1} suffix="mm" onChange={(distance) => setAl({ distance })} />
            </Row>
          )}
        </>
      )}
      <button className="btn wide" disabled={selOrder.length < 2} onClick={alignToReference}>
        Align
      </button>
      <Hint>
        {al.location === 'center'
          ? 'Centres the parts on the reference along the chosen axis.'
          : al.beside
            ? `Puts the parts ${al.distance} mm outside the reference's ${al.location} side${al.axis === 'both' ? ', centred on the other axis' : ''}.`
            : `Lines up the ${al.location} edges with the reference.`}
      </Hint>
    </Section>
    )}
    {tab === 'array' && (
    <Section title="Array">
      <Row label="Columns × rows">
        <NumberField value={arr.cols} min={1} max={50} step={1} precision={0} onChange={(cols) => setArr({ cols: Math.round(cols) })} />
        <NumberField value={arr.rows} min={1} max={50} step={1} precision={0} onChange={(rows) => setArr({ rows: Math.round(rows) })} />
      </Row>
      <Row label="Gap">
        <NumberField value={arr.gap} min={0} step={1} suffix="mm" onChange={(gap) => setArr({ gap })} />
      </Row>
      <button className="btn wide" disabled={parts.length !== 1 || !!parts[0]?.locked} onClick={arrayParts} title="Copies of the selected part in a grid on the bed">
        Create {arr.cols}×{arr.rows} array
      </button>
      <Hint>Select one part: copies of it are laid out in a grid on the bed, this many columns and rows, with the gap between them.</Hint>
    </Section>
    )}
    {tab === 'arrange' && (
    <Section title="Arrange">
      <Row label="Directions">
        <Segmented
          value={arr.axes.length === 2 ? 'xy' : arr.axes[0] === 'y' ? 'y' : 'x'}
          onChange={(v) => setArr({ axes: v === 'xy' ? ['x', 'y'] : [v] })}
          options={[
            { value: 'x', label: 'X' },
            { value: 'y', label: 'Y' },
            { value: 'xy', label: 'X + Y' },
          ]}
        />
      </Row>
      <button
        className="btn primary wide"
        onClick={autoArrange}
        title="Lay every part (selected, or all) on its largest flat face and arrange them along the chosen directions"
      >
        Auto arrange {parts.length ? `${parts.length} selected` : 'all parts'}
      </button>
      <Check checked={arr.autoAlignXY} onChange={(autoAlignXY) => setArr({ autoAlignXY })}>
        Turn parts to line up with X / Y
      </Check>
      <Hint>
        Finds each part's largest flat face it can stand on (coplanar faces like the bottoms of feet count together), puts it down, then lays the parts
        out along the chosen directions without stacking. Parts with no flat face keep their tilt.
      </Hint>
      <button className="btn wide" onClick={() => arrangeOnBed()} title="Lay out the selected parts (or all) without overlaps along the chosen directions, keeping their orientation">
        Arrange along {arr.axes.map((a) => a.toUpperCase()).join(' + ')} (keep orientation)
      </button>
      <Hint>{arrangeHint(arr.axes)}</Hint>
    </Section>
    )}
    </>
  );
}

function arrangeHint(axes: ('x' | 'y')[]): string {
  if (axes.length === 1) return `One line of parts along ${axes[0].toUpperCase()}, spaced by the gap.`;
  return 'Parts spread over X and Y together in a compact, roughly square grid, spaced by the gap. No bed or grid size is used.';
}

/** Lock (or unlock) the orientation of every part in Mesh prep at once. */
function LockAllButton() {
  const all = useStore((s) => s.parts);
  if (!all.length) return null;
  const locked = all.every((p) => p.lockRotation);
  return (
    <button className={`btn wide ${locked ? 'primary' : ''}`} onClick={() => setRotationLock(all.map((p) => p.id), !locked)} title="Every part in Mesh prep, selected or not">
      {Icon.rotLock} {locked ? `Unlock all orientations (${all.length} parts)` : `Lock all orientations (${all.length} parts)`}
    </button>
  );
}

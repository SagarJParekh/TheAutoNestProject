import { Check, Hint, Section } from '../controls';
import { getState, setState, useStore } from '../../state/store';
import { centeredPlane } from '../../state/math';
import { AxisCuts } from './PlaneControls';

export function ClipPanel() {
  const enabled = useStore((s) => s.clipEnabled);
  const clip = useStore((s) => s.clip);
  const all = useStore((s) => s.parts);
  const selection = useStore((s) => s.selection);
  // position the planes relative to the selection when there is one
  const parts = selection.length ? all.filter((p) => selection.includes(p.id)) : all;
  return (
    <Section title="Section clip">
      <Check checked={enabled} onChange={(clipEnabled) => setState({ clipEnabled })}>
        Enable section clip
      </Check>
      <AxisCuts kind="clip" value={clip} parts={parts} onChange={(c) => setState({ clip: c, clipEnabled: true })}>
        <div className="btn-row axis-buttons">
          <button className="btn" onClick={() => resetClip(parts)} title="Planes back through the middle of the parts, keeping the lower side">
            Reset
          </button>
        </div>
      </AxisCuts>
      <Hint>
        Non-destructive. Show: Outline keeps the whole part and draws only the section outline; Open hides one side and leaves the cut open to look inside; Wall hides one side and fills the cut face. Click on a part to move the planes to that point (Ctrl-click
        selects parts). Tick a plane to switch it on: X, Y, Z, IF (click IF, then a face: the plane goes on it) and VP (parallel to the screen as the view is now; click VP again after turning the view). The side button chooses which side is kept; ‹ › step by 1 mm or by the plane's snap distance (Shift: ten times). The clip also works over previews in every tool (Section clip card in the view).
      </Hint>
    </Section>
  );
}

export function resetClip(parts: Parameters<typeof centeredPlane>[1]) {
  const c = centeredPlane(getState().clip, parts.length ? parts : getState().parts);
  const r = c.rows;
  setState({ clip: { ...c, rows: r && { x: { ...r.x, flip: false }, y: { ...r.y, flip: false }, z: { ...r.z, flip: false } } } });
}

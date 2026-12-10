import { NumberField, Row } from '../controls';
import { commitPicks, getState, setState, useStore } from '../../state/store';
import { cancelPreview, regrowFace } from '../../state/actions';

export function FacePickSection({ tool }: { tool: 'extrude' | 'perforate' | 'solidify' | 'remesh' }) {
  const fs = useStore((s) => s.faceSelection);
  const pickMode = useStore((s) => s.pickMode);
  const tol = useStore((s) => s.settings[tool].angleTolerance);
  const multi = tool === 'extrude' || tool === 'solidify' || tool === 'remesh';
  return (
    <>
      <button className={`btn wide ${pickMode === 'face' ? 'primary' : ''}`} onClick={() => setState({ pickMode: pickMode === 'face' ? null : 'face', pickSlot: 'primary' })}>
        {pickMode === 'face'
          ? multi
            ? 'Click faces… (click here to finish)'
            : 'Click a face in the viewport…'
          : multi
            ? fs
              ? 'Add / remove faces…'
              : 'Pick faces…'
            : fs
              ? 'Pick another face'
              : 'Pick face…'}
      </button>
      {fs && (
        <p className="muted small">
          Selected {multi && (fs.groups?.length ?? 1) > 1 ? `${fs.groups!.length} faces · ` : ''}
          {fs.tris.length.toLocaleString()} triangles · {fs.area.toFixed(1)} mm²{fs.marked ? ' · from the Mark row' : ''}
        </p>
      )}
      {multi && (
        <button
          className="btn wide"
          disabled={!fs}
          onClick={() => {
            cancelPreview();
            commitPicks('Clear surface pick', { faceSelection: null, pickMode: getState().pickMode === 'face' ? null : getState().pickMode });
          }}
        >
          Clear selection
        </button>
      )}
      {multi && (
        <p className="muted small">
          {tool === 'solidify' || tool === 'remesh'
            ? 'Click the surface to take: it grows across smooth curvature up to edges sharper than the angle tolerance. Click more to add, click a picked one again to drop it.'
            : 'Click several faces to extrude them together; click a picked face again to drop it.'}
        </p>
      )}
      <Row label="Angle tolerance">
        <NumberField
          value={tol}
          min={0}
          max={89}
          step={0.5}
          suffix="°"
          title={tool === 'solidify' || tool === 'remesh' ? 'Grow the surface across neighbouring triangles that bend less than this from each other (organic surfaces: 15–30°)' : 'Grow the selection across neighbouring triangles within this angle of the picked face'}
          onChange={(v) => {
            const s = getState();
            setState({ settings: { ...s.settings, [tool]: { ...s.settings[tool], angleTolerance: v } } });
            regrowFace();
          }}
        />
      </Row>
    </>
  );
}

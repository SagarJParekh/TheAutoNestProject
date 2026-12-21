import { Check, Hint, Row, Section, Segmented } from '../controls';
import { fmtArea, fmtVolume, LABEL_SIZES, LABEL_STYLES, lengthIn, unitInfo, type LabelSize } from '../../state/units';
import { getState, setState, useStore } from '../../state/store';
import { meshWatertight } from '../../state/watertight';
import { previewMinBox } from '../../state/makeActions';
import { partShellsLabel, usePartStats } from './dimensionsData';
import type { Part } from '../../state/types';
import { PartPager } from './PartPager';

const useUnit = () => useStore((s) => s.settings.dimensions.unit ?? 'mm');

const f = (v: number, d = 2) => (Math.abs(v) < 0.5 * 10 ** -d ? 0 : v).toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d });

function DimToggles() {
  const d = useStore((s) => s.settings.dimensions);
  // after an import nothing is drawn on the part yet: the first tick switches the drawing on with just that item
  const quiet = useStore((s) => !!s.infoOnly || !!s.settings.dimensions.hide);
  const set = (patch: Partial<typeof d>) => {
    const base = getState().infoOnly && ('showDims' in patch || 'showName' in patch || 'showPath' in patch) ? { showDims: false, showName: false, showPath: false } : {};
    // ticking something to show also switches the drawing as a whole back on
    const on = patch.showDims || patch.showName || patch.showPath ? { hide: false } : {};
    setState({ infoOnly: false, settings: { ...getState().settings, dimensions: { ...getState().settings.dimensions, ...base, ...patch, ...on } } });
  };
  return (
    <Section title="Show on the part">
      <div className="btn-row">
        <Check checked={d.showDims && !quiet} onChange={(showDims) => set({ showDims })}>
          Dimensions
        </Check>
        <Check checked={d.showName && !quiet} onChange={(showName) => set({ showName })}>
          Part name
        </Check>
        <Check checked={d.showPath && !quiet} onChange={(showPath) => set({ showPath })}>
          Part path
        </Check>
        <Check checked={d.showUnits !== false} onChange={(showUnits) => set({ showUnits })} title="Write the unit after the sizes and measurements on the part (X 30.65 mm), or only the number (X 30.65)">
          Units
        </Check>
      </div>
      <Row label="Label style">
        <span className="muted">{LABEL_STYLES.find((x) => x.id === (d.style ?? 'classic'))?.label}</span>
      </Row>
      <div className="label-styles" role="radiogroup" aria-label="Label style">
        {LABEL_STYLES.map((x) => (
          <button key={x.id} role="radio" aria-checked={(d.style ?? 'classic') === x.id} className={`label-sample ${x.id} ${(d.style ?? 'classic') === x.id ? 'active' : ''}`} title={x.title} onClick={() => set({ style: x.id })}>
            <span>X 12.50</span>
          </button>
        ))}
      </div>
      <Row label="Label size">
        <Segmented<LabelSize> value={d.size ?? 'medium'} onChange={(size) => set({ size })} options={LABEL_SIZES.map((x) => ({ value: x.id, label: x.label, title: `${x.id[0].toUpperCase()}${x.id.slice(1)} labels` }))} />
      </Row>
    </Section>
  );
}

/**
 * Information of the parts: of the selected part, or with nothing selected of
 * one part at a time: ‹ › step through the parts and the list jumps to any of
 * them (several selected parts are stepped through the same way).
 */
export function DimensionsPanel({ parts }: { parts: Part[] }) {
  useStore((s) => s.meshInfoVersion);
  const all = useStore((s) => s.parts);
  const infoPart = useStore((s) => s.infoPart);
  const list = parts.length ? parts : all;
  if (!list.length)
    return (
      <Section title="Dimensions">
        <Hint>Open a part to see its bounding box and dimensions on the part, and all its information here.</Hint>
      </Section>
    );
  const at = Math.max(0, list.findIndex((p) => p.id === infoPart));
  return (
    <>
      {parts.length > 1 && <Combined parts={parts} />}
      {list.length > 1 && <PartPager parts={list} current={list[at].id} onPick={(infoPart) => setState({ infoPart })} note={parts.length ? 'selected' : ''} />}
      <PartDims key={list[at].id} part={list[at]} />
      <DimToggles />
      {parts.length > 0 && <MinBoxSection parts={parts} />}
    </>
  );
}

function MinBoxSection({ parts }: { parts: Part[] }) {
  const preview = useStore((s) => s.preview);
  const locked = parts.filter((p) => p.lockRotation).length;
  return (
    <Section title="Minimum box">
      <button className="btn wide" disabled={!!preview || locked === parts.length} onClick={() => previewMinBox()} title="Turn the parts so their smallest box lines up with X / Y / Z">
        Arrange in minimum dimension box
      </button>
      <Hint>
        Finds the smallest box around each selected part and turns the part so that box lines up with X / Y / Z: longest side along X, shortest along Z.
        {locked ? ` ${locked} part${locked > 1 ? 's have' : ' has'} the orientation locked and stay${locked > 1 ? '' : 's'} as it is.` : ''}
      </Hint>
    </Section>
  );
}

function Combined({ parts }: { parts: Part[] }) {
  const u = useUnit();
  const all = parts.map((p) => usePartStats(p));
  const min = [0, 1, 2].map((k) => Math.min(...all.map((m) => m.bounds.min[k])));
  const max = [0, 1, 2].map((k) => Math.max(...all.map((m) => m.bounds.max[k])));
  const vol = all.reduce((a, m) => a + Math.abs(m.volume), 0);
  const area = all.reduce((a, m) => a + m.area, 0);
  const tris = all.reduce((a, m) => a + m.triangles, 0);
  return (
    <Section title={`${parts.length} parts together`}>
      <div className="dim-big">
        <span><b>X</b> {lengthIn(max[0] - min[0], u)}</span>
        <span><b>Y</b> {lengthIn(max[1] - min[1], u)}</span>
        <span><b>Z</b> {lengthIn(max[2] - min[2], u)}</span>
        <em>{unitInfo(u).label}</em>
      </div>
      <dl className="info" data-total-info>
        <dt title="The volumes of the selected parts added up">Total volume</dt>
        <dd>{fmtVolume(vol, u)}</dd>
        <dt title="The surface areas of the selected parts added up">Total surface area</dt>
        <dd>{fmtArea(area, u)}</dd>
        <dt>Triangles</dt>
        <dd>{tris.toLocaleString()}</dd>
      </dl>
    </Section>
  );
}

function PartDims({ part }: { part: Part }) {
  const u = useUnit();
  const L = (v: number) => lengthIn(v, u);
  const m = usePartStats(part);
  useStore((s) => s.settings.repair.ignoreNonManifold);
  const wt = meshWatertight(part.mesh);
  const t = part.transform;
  const c = [0, 1, 2].map((k) => (m.bounds.min[k] + m.bounds.max[k]) / 2);
  const boxVol = m.size[0] * m.size[1] * m.size[2];
  return (
    <Section title={part.name}>
      <div className="dim-big">
        <span><b>X</b> {L(m.size[0])}</span>
        <span><b>Y</b> {L(m.size[1])}</span>
        <span><b>Z</b> {L(m.size[2])}</span>
        <em>{unitInfo(u).label}</em>
      </div>
      <dl className="info">
        <dt className="key">Part name</dt>
        <dd className="key">{part.name}</dd>
        <dt title="Browsers only reveal the file name, plus the folder path when a folder was dropped or chosen">File / path</dt>
        <dd className="path">{part.sourcePath ?? part.source ?? '-'}</dd>
        {part.importedAt && (
          <>
            <dt>Imported</dt>
            <dd>{new Date(part.importedAt).toLocaleString()}</dd>
          </>
        )}
        <dt>Min</dt>
        <dd>{m.bounds.min.map(L).join(', ')} {unitInfo(u).label}</dd>
        <dt>Max</dt>
        <dd>{m.bounds.max.map(L).join(', ')} {unitInfo(u).label}</dd>
        <dt>Centre</dt>
        <dd>{c.map(L).join(', ')} {unitInfo(u).label}</dd>
        <dt className="key">Volume</dt>
        <dd className="key">
          {fmtVolume(Math.abs(m.volume), u)}
          {m.volume < 0 ? ' (inside-out)' : ''}
          {u === 'mm' && (
            <>
              <br />
              <span className="muted">{f(Math.abs(m.volume) / 1000, 3)} cm³</span>
            </>
          )}
        </dd>
        <dt className="key">Surface area</dt>
        <dd className="key">
          {fmtArea(m.area, u)}
          {u === 'mm' && (
            <>
              <br />
              <span className="muted">{f(m.area / 100, 2)} cm²</span>
            </>
          )}
        </dd>
        <dt>Bounding box</dt>
        <dd>
          {fmtVolume(boxVol, u)} ({boxVol > 0 ? f((Math.abs(m.volume) / boxVol) * 100, 1) : '0'}% filled)
        </dd>
        <dt>Triangles</dt>
        <dd>{m.triangles.toLocaleString()}</dd>
        <dt>Vertices</dt>
        <dd>{m.vertices.toLocaleString()}</dd>
        <dt className="key">Shells</dt>
        <dd className="key">{partShellsLabel(part)}</dd>
        <dt className="key">Watertight</dt>
        <dd className="key">
          {wt === undefined ? <span className="muted">checking…</span> : wt ? <span className="badge ok">yes</span> : <span className="badge bad">no</span>}
        </dd>
        <dt>Position</dt>
        <dd>{t.position.map(L).join(', ')} {unitInfo(u).label}</dd>
        <dt>Rotation</dt>
        <dd>{t.rotation.map((v) => f(v, 1)).join('°, ')}°</dd>
        <dt>Scale</dt>
        <dd>{t.scale.map((v) => f(v * 100, 1)).join('%, ')}%</dd>
        {part.source && (
          <>
            <dt>Source</dt>
            <dd className="ellipsis" title={part.source}>
              {part.source}
            </dd>
          </>
        )}
      </dl>
    </Section>
  );
}

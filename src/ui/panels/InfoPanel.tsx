import { useMemo } from 'react';
import { measureMesh } from '../../geometry/measure';
import { Section } from '../controls';
import { useStore } from '../../state/store';
import { matrixOf } from '../../state/math';
import { meshWatertight } from '../../state/watertight';
import type { Part } from '../../state/types';
import { CAD_EXTENSIONS, reimportSource, sourceFiles } from '../../state/actions';
import { extensionOf } from '../../loaders/registry';

const f = (v: number, d = 2) =>
  (Math.abs(v) < 0.5 * 10 ** -d ? 0 : v).toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d });

export function InfoPanel({ parts }: { parts: Part[] }) {
  useStore((s) => s.meshInfoVersion);
  if (parts.length === 1) return <SingleInfo part={parts[0]} />;
  return <ManyInfo parts={parts} />;
}

// one part's figures are kept while its mesh and transform stay the same, so selecting
// many parts again does not measure them all again
const measured = new WeakMap<Part['mesh'], { t: Part['transform']; m: ReturnType<typeof measureMesh> }>();
function measureOf(p: Part) {
  const hit = measured.get(p.mesh);
  if (hit && hit.t === p.transform) return hit.m;
  const m = measureMesh(p.mesh, matrixOf(p.transform).elements);
  measured.set(p.mesh, { t: p.transform, m });
  return m;
}

/** Totals of the selected parts: volume and surface added up, and the box around them all. */
function ManyInfo({ parts }: { parts: Part[] }) {
  const t = useMemo(() => {
    let volume = 0, area = 0, triangles = 0, insideOut = 0;
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const p of parts) {
      const m = measureOf(p);
      volume += Math.abs(m.volume);
      if (m.volume < 0) insideOut++;
      area += m.area;
      triangles += m.triangles;
      for (let i = 0; i < 3; i++) {
        min[i] = Math.min(min[i], m.bounds.min[i]);
        max[i] = Math.max(max[i], m.bounds.max[i]);
      }
    }
    return { volume, area, triangles, insideOut, size: max.map((v, i) => v - min[i]) };
  }, [parts]);
  return (
    <Section title={`${parts.length} parts selected`}>
      <dl className="info" data-total-info2>
        <dt title="The box around all the selected parts">Size (all)</dt>
        <dd>
          {f(t.size[0])} × {f(t.size[1])} × {f(t.size[2])} mm
        </dd>
        <dt>Triangles</dt>
        <dd>{t.triangles.toLocaleString()}</dd>
        <dt title="The volumes of the selected parts added up">Total volume</dt>
        <dd>
          {f(t.volume / 1000, 3)} cm³{t.insideOut ? ` (${t.insideOut} inside-out)` : ''}
        </dd>
        <dt title="The surface areas of the selected parts added up">Total surface</dt>
        <dd>{f(t.area / 100, 2)} cm²</dd>
      </dl>
    </Section>
  );
}

function SingleInfo({ part }: { part: Part }) {
  const m = useMemo(() => measureMesh(part.mesh, matrixOf(part.transform).elements), [part.mesh, part.transform]);
  useStore((s) => s.settings.repair.ignoreNonManifold);
  const wt = meshWatertight(part.mesh);
  const quality = useStore((s) => s.settings.importQuality);
  const canReimport = !!part.source && CAD_EXTENSIONS.has(extensionOf(part.source)) && sourceFiles.has(part.source);
  return (
    <Section
      title="Info"
      actions={
        canReimport && (
          <button className="mini" title="Re-tessellate all parts from this CAD file at the CAD quality chosen in the toolbar" onClick={() => reimportSource(part.source!)}>
            Re-import ({quality})
          </button>
        )
      }
    >
      <dl className="info">
        <dt>Size</dt>
        <dd>
          {f(m.size[0])} × {f(m.size[1])} × {f(m.size[2])} mm
        </dd>
        <dt>Min</dt>
        <dd>
          {f(m.bounds.min[0])}, {f(m.bounds.min[1])}, {f(m.bounds.min[2])}
        </dd>
        <dt>Triangles</dt>
        <dd>{m.triangles.toLocaleString()}</dd>
        <dt>Volume</dt>
        <dd>
          {f(Math.abs(m.volume) / 1000, 3)} cm³{m.volume < 0 ? ' (inside-out)' : ''}
        </dd>
        <dt>Surface</dt>
        <dd>{f(m.area / 100, 2)} cm²</dd>
        <dt>Watertight</dt>
        <dd>
          {wt === undefined ? (
            <span className="muted">checking…</span>
          ) : wt ? (
            <span className="badge ok">yes</span>
          ) : (
            <span className="badge bad">no</span>
          )}
        </dd>
      </dl>
    </Section>
  );
}

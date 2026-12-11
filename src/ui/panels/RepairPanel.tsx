import { useEffect } from 'react';
import { Check, Hint, NumberField, Row, Section, Segmented } from '../controls';
import { FixExtras } from './RepairTabs';
import { ShellsTab, TriEditTab, OpenEdgesSection } from './EditTabs';
import { getState, setState, useStore } from '../../state/store';
import { analyzePart, previewFillHoles, previewRepair, repairParts } from '../../state/actions';
import { previewCleanTriangles, previewFixNonManifold } from '../../state/repairActions';
import type { Part, RepairTab, ToolSettings } from '../../state/types';
import { highlightColors } from '../../state/contrast';
import { countsWatertight } from '../../state/watertight';
import { ErrorNavigator } from './ErrorNavigator';
import { live } from '../../state/livePreview';
import { PartPager } from './PartPager';

export function RepairPanel({ parts }: { parts: Part[] }) {
  const tab = useStore((s) => s.repairTab);
  const part = parts.length === 1 ? parts[0] : null;
  const hasReport = useStore((s) => !!(part && s.analysis[part.id]?.mesh === part.mesh));
  useEffect(() => {
    // the only part, shown here with nothing selected: select it, so the repair buttons act on it
    if (part && !getState().selection.length) setState({ selection: [part.id] });
  }, [part]);
  useEffect(() => {
    // analyse automatically (in every tab, so problems stay highlighted while editing)
    if (part && !hasReport && part.mesh.indices.length / 3 < 3_000_000) analyzePart(part.id);
  }, [part, hasReport]);
  // several parts are gone through one at a time: the group is remembered while one of them is open
  const all = useStore((s) => s.parts);
  const groupIds = useStore((s) => s.repairGroup);
  const many = parts.length > 1 ? parts : parts.length === 0 && all.length > 1 ? all : null;
  const group = many ?? (part && groupIds?.includes(part.id) ? all.filter((p) => groupIds.includes(p.id)) : null);
  const wasSelection = many ? parts.length > 1 : !!groupIds && groupIds.length < all.length;
  const open = (id: string) => setState({ selection: [id], repairGroup: (group ?? []).map((p) => p.id), pickMode: null, preview: null });
  return (
    <>
      {group && group.length > 1 && (
        <>
          <PartPager parts={group} current={part?.id} onPick={open} note={wasSelection ? 'selected' : ''} placeholder="Choose a part" />
          {part && (
            <div className="info-pager-back">
              <button className="mini" onClick={() => setState({ selection: wasSelection ? group.map((p) => p.id) : [], preview: null, pickMode: null })} title="Back to the list of all these parts">
                ‹ All {group.length} parts
              </button>
            </div>
          )}
        </>
      )}
      <div className="repair-tabs">
        <Segmented<RepairTab>
          value={tab}
          onChange={(repairTab) => setState({ repairTab, pickMode: null, preview: null })}
          options={[
            { value: 'fix', label: 'Fix' },
            { value: 'shells', label: 'Shells' },
            { value: 'edit', label: 'Edit' },
          ]}
        />
      </div>
      {tab !== 'fix' && part && <ErrorNavigator part={part} compact />}
      {tab === 'fix' && <FixTab parts={parts} />}
      {tab === 'shells' && <ShellsTab parts={parts} />}
      {tab === 'edit' && <TriEditTab parts={parts} />}
    </>
  );
}

function FixTab({ parts }: { parts: Part[] }) {
  const part = parts.length === 1 ? parts[0] : null;
  const shownColor = useStore((s) => s.appearance.selection);
  const entry = useStore((s) => (part ? s.analysis[part.id] : undefined));
  const settings = useStore((s) => s.settings);
  const preview = useStore((s) => s.preview);
  const report = entry && part && entry.mesh === part.mesh ? entry.report : null;
  const ix = useStore((s) => (part ? s.intersections[part.id] : undefined));
  const crossing = ix && part && ix.mesh === part.mesh ? ix.report.intersecting.length + ix.report.overlapping.length : 0;

  const setRepair = (patch: Partial<ToolSettings['repair']>) =>
    setState({ settings: { ...getState().settings, repair: { ...getState().settings.repair, ...patch } } });
  const ignoreNM = settings.repair.ignoreNonManifold;
  /** ignore non-manifold edges: not a problem, not highlighted, left alone by Auto repair */
  const setIgnoreNM = (on: boolean) => {
    try {
      localStorage.setItem('autonest.ignoreNonManifold', on ? '1' : '0');
    } catch {
      /* storage unavailable */
    }
    const st = getState();
    setState({
      settings: { ...st.settings, repair: { ...st.settings.repair, ignoreNonManifold: on }, highlight: { ...st.settings.highlight, nonManifold: !on } },
      meshInfoVersion: st.meshInfoVersion + 1,
    });
  };
  const setHl = (patch: Partial<ToolSettings['highlight']>) =>
    setState({ settings: { ...getState().settings, highlight: { ...getState().settings.highlight, ...patch } } });

  if (!part)
    return (
      <>
        <RepairManySection />
        <ManyAnalysis parts={parts} />
        <Section title="Repair">
          <Hint>
            {parts.length > 1
              ? `${parts.length} parts are selected: select just one (click it in the view or the parts list) to analyse it and see its problems in detail.`
              : 'Click a part (in the view or the parts list) to analyse it and see its problems in detail.'}
          </Hint>
        </Section>
      </>
    );

  const rowItem = (label: string, value: number, color?: string, bad = value > 0, fix?: { label: string; run: () => void }) => (
    <>
      <dt>
        {color && <i className="dot" style={{ background: color }} />}
        {label}
      </dt>
      <dd className={bad ? 'warn' : 'okc'}>
        {fix && value > 0 && (
          <button className="mini fix-btn" disabled={!!preview || part.locked} onClick={fix.run}>
            {fix.label}
          </button>
        )}
        {value.toLocaleString()}
      </dd>
    </>
  );

  const wt = !!report && countsWatertight(report, ignoreNM);
  const nmIgnored = !!report && wt && !report.watertight;
  // the part is selected here, so it is drawn in the selection colour
  const hc = highlightColors(shownColor);
  return (
    <>
      <Section
        title={`Analysis: ${part.name}`}
        actions={
          <button className="mini" onClick={() => analyzePart(part.id)}>
            {report ? 'Re-run' : 'Analyse'}
          </button>
        }
      >
        {!report && <Hint>Run the analysis to find problems.</Hint>}
        {report && (
          <>
            <div className={`verdict ${wt && !crossing ? 'ok' : 'bad'}`}>
              {!wt
                ? 'Not watertight'
                : crossing
                  ? 'Watertight, but triangles intersect (see below)'
                  : nmIgnored
                    ? `Watertight: ready to print (${report.nonManifoldEdges.toLocaleString()} non-manifold edge${report.nonManifoldEdges === 1 ? '' : 's'} ignored)`
                    : 'Watertight: ready to print'}
            </div>
            <dl className="info">
              {rowItem('Open edges (holes / open surfaces)', report.openEdges - (report.crackEdges ?? 0), hc.open)}
              {rowItem('Stitchable cracks', report.crackEdges ?? 0, hc.crack)}
              {rowItem('Holes', report.holes)}
              {rowItem(ignoreNM ? 'Non-manifold edges (ignored)' : 'Non-manifold edges', report.nonManifoldEdges, hc.nonManifold, ignoreNM ? false : undefined, ignoreNM ? undefined : { label: 'Fix', run: () => previewFixNonManifold(true) })}
              {rowItem('Flipped triangles', report.flippedTriangles, '#d040ff')}
              {rowItem('Degenerate triangles', report.degenerateTriangles, '#00e0ff', undefined, { label: 'Remove', run: () => previewCleanTriangles('degenerate') })}
              {rowItem('Duplicate triangles', report.duplicateTriangles, '#ffd400', undefined, { label: 'Remove', run: () => previewCleanTriangles('duplicates') })}
              {rowItem('Doubled walls (shells touching)', report.internalWalls ?? 0, '#00e68a', false, { label: 'Remove', run: () => previewCleanTriangles('walls') })}
              {rowItem('Shells', report.shells, undefined, report.shells > 1)}
            </dl>
            <div className="btn-grid two">
              <button className="btn" disabled={!!preview || part.locked} onClick={() => previewCleanTriangles('duplicates')}>
                Remove duplicates
              </button>
              <button className="btn" disabled={!!preview || part.locked} onClick={() => previewFixNonManifold(true)} title="Keeps the best pair of triangles on each non-manifold edge, removes the rest and fills the openings">
                Fix non-manifold edges
              </button>
            </div>
            <Check
              checked={ignoreNM}
              onChange={setIgnoreNM}
              title="Non-manifold edges (shared by more than two triangles) are not counted as a problem: a part whose only problem they are shows as watertight, and Auto repair leaves them as they are"
            >
              Ignore non-manifold edges
            </Check>
            <Row label="Highlight">
              <Check checked={settings.highlight.open} onChange={(open) => setHl({ open })}>Open</Check>
              <Check checked={settings.highlight.nonManifold} onChange={(nonManifold) => setHl({ nonManifold })}>Non-manifold</Check>
              <Check checked={settings.highlight.flipped} onChange={(flipped) => setHl({ flipped })}>Flipped</Check>
            </Row>
          </>
        )}
      </Section>

      {report && <ErrorNavigator part={part} />}

      {report && report.loops.length > 0 && (
        <Section
          title={`Holes (${report.loops.length})`}
          actions={
            <button className="mini" disabled={!!preview || part.locked} onClick={() => previewFillHoles()}>
              Fill all
            </button>
          }
        >
          <ul className="hole-list" onMouseLeave={() => setHl({ holeIndex: null })}>
            {report.loops.slice(0, 300).map((l, i) => (
              <li key={i} onMouseEnter={() => setHl({ holeIndex: i })} className={settings.highlight.holeIndex === i ? 'hover' : ''}>
                <span>
                  #{i + 1} · {l.vertices.length} edges · {l.perimeter.toFixed(2)} mm
                </span>
                <button className="mini" disabled={!!preview || part.locked} onClick={() => previewFillHoles([i])}>
                  Fill
                </button>
              </li>
            ))}
          </ul>
          {report.loops.length > 300 && <Hint>Showing the first 300 holes.</Hint>}
        </Section>
      )}

      {report && report.openEdges > 0 && <OpenEdgesSection part={part} openEdges={report.openEdges} />}

      <Section title="Auto repair">
        <Check checked={settings.repair.stitch} onChange={(stitch) => setRepair({ stitch })}>
          Stitch cracks
        </Check>
        <Check checked={settings.repair.fillHoles} onChange={(fillHoles) => setRepair({ fillHoles })}>
          Fill holes
        </Check>
        <Check
          checked={(settings.repair.innerShells ?? 'remove') === 'remove'}
          onChange={(v) => setRepair({ innerShells: v ? 'remove' : 'keep' })}
          title="Closed shells that lie wholly inside another closed shell: cavities, and pieces lost inside the material. Ticked: they are removed and the part is solid. Not ticked: they stay as cavities, and their volume is taken off the part"
        >
          Make solid (remove inner shells)
        </Check>
        <Check checked={settings.repair.removeSmallShells} onChange={(removeSmallShells) => setRepair({ removeSmallShells })}>
          Remove small floating shells
        </Check>
        {settings.repair.removeSmallShells && (
          <Row label="Smaller than">
            <NumberField
              value={settings.repair.smallShellRatio * 100}
              min={0}
              max={100}
              suffix="% vol"
              onChange={(v) => setRepair({ smallShellRatio: v / 100 })}
            />
          </Row>
        )}
        <Row label="Weld distance">
          <NumberField
            value={settings.repair.weldTolerance}
            min={0}
            step={0.001}
            precision={4}
            suffix="mm"
            title="0 = automatic"
            onChange={(weldTolerance) => setRepair({ weldTolerance })}
          />
        </Row>
        <button className="btn primary wide" data-enter disabled={!!preview || part.locked} onClick={() => live(previewRepair)}>
          Auto repair…
        </button>
        {ignoreNM && <Hint>Non-manifold edges are ignored (see Analysis): Auto repair leaves them as they are.</Hint>}
        <Hint>Welds duplicate vertices, removes degenerate/duplicate triangles, stitches cracks, fixes winding, fills holes. Shows a before/after summary before applying.</Hint>
      </Section>
      <FixExtras part={part} />
      <RepairManySection />
    </>
  );
}

/**
 * Analysis of several parts at a glance (the selected ones, or all): one line
 * per part with what is wrong with it. Parts not analysed yet are analysed
 * one after the other; a click on a line selects that part for the details.
 */
function ManyAnalysis({ parts }: { parts: Part[] }) {
  const all = useStore((s) => s.parts);
  const analysis = useStore((s) => s.analysis);
  const ignore = useStore((s) => s.settings.repair.ignoreNonManifold);
  const busy = useStore((s) => s.jobs.length > 0);
  const list = (parts.length ? parts : all).slice(0, 60);
  const reportOf = (p: Part) => (analysis[p.id]?.mesh === p.mesh ? analysis[p.id].report : null);
  const next = list.find((p) => !reportOf(p) && p.mesh.indices.length / 3 < 3_000_000);
  useEffect(() => {
    // one at a time, and never while another job (such as the repair itself) is running
    if (next && !busy) void analyzePart(next.id, true);
  }, [next, busy]);
  if (!list.length) return null;
  const total = (parts.length ? parts : all).length;
  const ok = list.filter((p) => {
    const r = reportOf(p);
    return r && countsWatertight(r, ignore);
  }).length;
  return (
    <Section title={`Analysis (${ok} of ${total} watertight)`}>
      <ul className="many-analysis">
        {list.map((p) => {
          const r = reportOf(p);
          const good = !!r && countsWatertight(r, ignore);
          const issues = r
            ? [
                r.openEdges ? `${r.openEdges.toLocaleString()} open edges` : '',
                r.nonManifoldEdges && !ignore ? `${r.nonManifoldEdges.toLocaleString()} non-manifold` : '',
                r.flippedTriangles ? `${r.flippedTriangles.toLocaleString()} flipped` : '',
              ].filter(Boolean)
            : [];
          return (
            <li key={p.id}>
              <button className="many-row" onClick={() => setState({ selection: [p.id], repairGroup: (parts.length ? parts : all).map((x) => x.id) })} title="Open this part to see its analysis in detail">
                <span className="many-name">{p.name}</span>
                <span className={!r ? 'muted' : good ? 'okc' : 'warn'}>
                  {!r ? (p.mesh.indices.length / 3 < 3_000_000 ? 'analysing…' : 'select to analyse') : good ? 'watertight' : issues.join(', ') || 'not watertight'}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {total > list.length && <Hint>… and {total - list.length} more parts.</Hint>}
    </Section>
  );
}

/** Repair several parts at once with the settings below (selected parts, or all). */
function RepairManySection() {
  const selection = useStore((s) => s.selection);
  const total = useStore((s) => s.parts.filter((p) => !p.locked).length);
  const preview = useStore((s) => s.preview);
  return (
    <Section title="Repair several parts">
      <div className="btn-grid two">
        <button className="btn" disabled={!selection.length || !!preview} onClick={() => repairParts('selected')}>
          Repair selected ({selection.length})
        </button>
        <button className="btn primary" disabled={!total || !!preview} onClick={() => repairParts('all')}>
          Repair all ({total})
        </button>
      </div>
      <Hint>Runs the auto repair (with the options of the Auto repair section) on every part together: one preview, one undo step.</Hint>
    </Section>
  );
}

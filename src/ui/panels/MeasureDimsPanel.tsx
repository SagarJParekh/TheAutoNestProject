import { Hint, Row, Segmented } from '../controls';
import { getState, setState, useStore } from '../../state/store';
import { setTool } from '../../state/actions';
import { LENGTH_UNITS, type LengthUnit } from '../../state/units';
import { MeasurePanel } from './MeasurePanel';
import { DimensionsPanel } from './DimensionsPanel';
import type { Part } from '../../state/types';

/**
 * Measure and Dimensions in one tool: measure between points, edges, faces,
 * holes (Measure), or see the size, volume and information of the selected
 * parts on the part (Dimensions). One unit setting for both.
 */
export function MeasureDimsPanel({ parts }: { parts: Part[] }) {
  const tool = useStore((s) => s.tool);
  const thickness = useStore((s) => !!s.thicknessTab);
  const all = useStore((s) => s.parts);
  const unit = useStore((s) => s.settings.dimensions.unit ?? 'mm');
  const setUnit = (u: LengthUnit) => {
    const st = getState().settings;
    setState({ settings: { ...st, dimensions: { ...st.dimensions, unit: u } } });
  };
  const tab = tool === 'dimensions' ? 'dimensions' : thickness ? 'thickness' : 'measure';
  const open = (t: 'measure' | 'dimensions' | 'thickness') => {
    setTool(t === 'dimensions' ? 'dimensions' : 'measure');
    const st = getState().settings;
    // on the Thickness tab a click on the part probes the wall thickness there
    const mode = t === 'thickness' ? 'thickness' : t === 'measure' && thickness && st.measure.mode === 'thickness' ? 'distance' : st.measure.mode;
    setState({ thicknessTab: t === 'thickness', settings: { ...st, measure: { ...st.measure, mode, pickAs: mode === st.measure.mode ? st.measure.pickAs : 'point' } } });
  };
  // sizes are shown for the selected parts, or for the only part there is
  const shown = parts.length || all.length !== 1 ? parts : all;
  return (
    <>
      <div className="repair-tabs three-tabs">
        <Segmented
          value={tab}
          onChange={open}
          options={[
            { value: 'measure', label: 'Measure', title: 'Click on parts: distances, angles, diameters (D)' },
            { value: 'dimensions', label: 'Dimensions', title: 'Size, volume and information of the selected parts, drawn on the part (I)' },
            { value: 'thickness', label: 'Thickness', title: 'Wall thickness analysis: heat map of the part, or the areas thinner than a limit' },
          ]}
        />
      </div>
      <div className="section-body">
        <Row label="Units">
          <Segmented<LengthUnit> value={unit} onChange={setUnit} options={LENGTH_UNITS.map((u) => ({ value: u.id, label: u.label, title: u.title }))} />
        </Row>
        <Hint>Measurements and part sizes are shown together. Drag any label in the view to move it; double-click it to put it back.</Hint>
      </div>
      {tool === 'dimensions' ? <DimensionsPanel parts={shown} /> : <MeasurePanel thickness={thickness} />}
    </>
  );
}

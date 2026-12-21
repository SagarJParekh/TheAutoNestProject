import { useKeys } from '../keymap';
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
  const tip = useKeys();
  const tool = useStore((s) => s.tool);
  const thickness = useStore((s) => !!s.thicknessTab);
  const dimsOn = useStore((s) => !s.settings.dimensions.hide && !s.infoOnly);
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
  return (
    <>
      <div className="repair-tabs three-tabs">
        <Segmented
          value={tab}
          onChange={open}
          options={[
            { value: 'measure', label: 'Measure', title: tip('Click on parts: distances, angles, diameters (D)') },
            { value: 'dimensions', label: 'Dimensions', title: tip('Size, volume and information of the selected parts, drawn on the part (I)') },
            { value: 'thickness', label: 'Thickness', title: 'Wall thickness analysis: heat map of the part, or the areas thinner than a limit' },
          ]}
        />
      </div>
      <div className="section-body">
        <Row label="Units">
          <Segmented<LengthUnit> value={unit} onChange={setUnit} options={LENGTH_UNITS.map((u) => ({ value: u.id, label: u.label, title: u.title }))} />
        </Row>
        <Row label="Dimensions on the part">
          <Segmented<'on' | 'off'>
            value={dimsOn ? 'on' : 'off'}
            onChange={(v) => {
              const st = getState().settings;
              setState({ ...(v === 'on' ? { infoOnly: false } : {}), settings: { ...st, dimensions: { ...st.dimensions, hide: v === 'off' } } });
            }}
            options={[
              { value: 'on', label: 'On', title: 'Draw the sizes, name and path of the part in the view' },
              { value: 'off', label: 'Off', title: 'Hide the sizes, name and path of the part: measure or check thickness with a clear view' },
            ]}
          />
        </Row>
        <Hint>Measurements and part sizes are shown together. Drag any label in the view to move it; double-click it to put it back.</Hint>
      </div>
      {tool === 'dimensions' ? <DimensionsPanel parts={parts} /> : <MeasurePanel thickness={thickness} />}
    </>
  );
}

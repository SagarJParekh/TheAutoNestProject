import { Row, Segmented } from '../controls';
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
  const unit = useStore((s) => s.settings.dimensions.unit ?? 'mm');
  const setUnit = (u: LengthUnit) => {
    const st = getState().settings;
    setState({ settings: { ...st, dimensions: { ...st.dimensions, unit: u } } });
  };
  return (
    <>
      <div className="repair-tabs two-tabs">
        <Segmented
          value={tool === 'dimensions' ? 'dimensions' : 'measure'}
          onChange={(t) => setTool(t)}
          options={[
            { value: 'measure', label: 'Measure', title: 'Click on parts: distances, angles, diameters, wall thickness (D)' },
            { value: 'dimensions', label: 'Dimensions', title: 'Size, volume and information of the selected parts, drawn on the part (I)' },
          ]}
        />
      </div>
      <div className="section-body">
        <Row label="Units">
          <Segmented<LengthUnit> value={unit} onChange={setUnit} options={LENGTH_UNITS.map((u) => ({ value: u.id, label: u.label, title: u.title }))} />
        </Row>
      </div>
      {tool === 'dimensions' ? <DimensionsPanel parts={parts} /> : <MeasurePanel />}
    </>
  );
}

import type { ReactNode } from 'react';
import { Icon } from './icons';
import { useStore } from '../state/store';
import { setTool } from '../state/actions';
import { useKeys } from './keymap';
import type { ToolId } from '../state/types';

interface RibbonTool {
  id: ToolId;
  /** full name, shown in the tooltip */
  label: string;
  /** name under the icon */
  short?: string;
  icon: ReactNode;
  /** keyboard shortcut, when the tool has one */
  key?: string;
}

/** Every Mesh prep tool, in named groups: icon above, name below. */
const GROUPS: { caption: string; tools: RibbonTool[] }[] = [
  {
    caption: 'Place',
    tools: [
      { id: 'transform', label: 'Transform', icon: Icon.transform, key: 'T' },
      { id: 'align', label: 'Align', icon: Icon.align, key: 'A' },
    ],
  },
  {
    caption: 'Repair',
    tools: [
      { id: 'repair', label: 'Repair', icon: Icon.repair, key: 'R' },
      { id: 'remesh', label: 'Remesh', icon: Icon.remesh },
      { id: 'wrap', label: 'Shrinkwrap', short: 'Wrap', icon: Icon.wrap },
      { id: 'solidify', label: 'Surface to Solid', short: 'To solid', icon: Icon.solidify },
    ],
  },
  {
    caption: 'Modify',
    tools: [
      { id: 'clip', label: 'Clip & Cut', icon: Icon.cut, key: 'C / X' },
      { id: 'boolean', label: 'Boolean', icon: Icon.boolean },
      { id: 'hollow', label: 'Hollow', icon: Icon.hollow, key: 'H' },
      { id: 'lattice', label: 'Lattice', icon: Icon.lattice },
      { id: 'perforate', label: 'Perforate', icon: Icon.perforate, key: 'P' },
      { id: 'extrude', label: 'Extrude', icon: Icon.extrude, key: 'E' },
      { id: 'offset', label: 'Offset', icon: Icon.offset, key: 'U' },
      { id: 'blend', label: 'Fillet & Chamfer', short: 'Fillet', icon: Icon.fillet },
    ],
  },
  {
    caption: 'Add',
    tools: [
      { id: 'shapes', label: 'Shapes', icon: Icon.shapes },
      { id: 'label', label: 'Label', icon: Icon.label, key: 'L' },
      { id: 'texture', label: 'Texture', icon: Icon.texture, key: 'K' },
      { id: 'props', label: 'Props', icon: Icon.props, key: 'S' },
      { id: 'vc', label: 'VC Module', short: 'VC mould', icon: Icon.mould },
    ],
  },
  {
    caption: 'Inspect',
    tools: [
      { id: 'measure', label: 'Measure & Dimensions', short: 'Measure', icon: Icon.measure, key: 'D / I' },
      { id: 'report', label: 'Report', icon: Icon.report, key: 'N' },
    ],
  },
];

/** A tool's button stays lit while one of its sub-tools is open (Cut under Clip & Cut, Dimensions under Measure). */
const isOpen = (id: ToolId, tool: ToolId) => tool === id || (id === 'clip' && tool === 'cut') || (id === 'measure' && tool === 'dimensions');

export function Ribbon() {
  const tool = useStore((s) => s.tool);
  const tip = useKeys();
  return (
    <div className="tb-row tools-row" role="toolbar" aria-label="Tools">
      {GROUPS.map((g) => (
        <div className="rb-group" key={g.caption}>
          <div className="rb-tools">
            {g.tools.map((t) => {
              const on = isOpen(t.id, tool);
              return (
                <button
                  key={t.id}
                  className={`tb tool rb-tool ${on ? 'active' : ''}`}
                  aria-pressed={on}
                  title={t.key ? tip(`${t.label} (${t.key})`) : t.label}
                  onClick={() => setTool(on && t.id !== 'transform' ? 'transform' : t.id)}
                >
                  {t.icon}
                  <span>{t.short ?? t.label}</span>
                </button>
              );
            })}
          </div>
          <div className="rb-caption">{g.caption}</div>
        </div>
      ))}
    </div>
  );
}

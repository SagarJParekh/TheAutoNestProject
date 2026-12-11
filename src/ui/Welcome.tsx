import { Icon } from './icons';
import { useStore } from '../state/store';
import { importableExtensions } from '../loaders/registry';
import plane from '../assets/brand/doodle-plane.webp';

/** The formats worth naming first; the rest follow in the order the loaders list them. */
const FIRST = ['stl', 'step', 'stp', '3mf', 'obj', 'x_t', 'iges', 'igs'];

/**
 * Shown in the view until the first part is open: one clear way in, what the
 * tool takes, and the three steps from a file to a build.
 */
export function Welcome({ onOpen }: { onOpen: () => void }) {
  const empty = useStore((s) => (s.workspace === 'build' ? s.buildGen.parts.length === 0 && !s.buildGen.busy : s.parts.length === 0));
  const busy = useStore((s) => s.jobs.length > 0);
  const build = useStore((s) => s.workspace === 'build');
  const dialog = useStore((s) => s.showExport || s.showShortcuts || s.showSearch);
  // making a shape needs no part: the card must not cover the shape or its preview
  const making = useStore((s) => s.workspace !== 'build' && (s.tool === 'shapes' || !!s.preview));
  if (!empty || busy || dialog || making) return null;
  const all = importableExtensions();
  const formats = [...FIRST.filter((e) => all.includes(e)), ...all.filter((e) => !FIRST.includes(e))].slice(0, 12);
  return (
    <div className="welcome">
      <div className="welcome-card">
        <span className="eyebrow">{build ? 'Build generation' : 'Mesh prep'}</span>
        <h1>{build ? 'Add parts to build' : 'Open a part to begin'}</h1>
        <p>
          {build
            ? 'Choose the files to print. Athena Autonest places them on the platform of your printer and adds supports where they are needed.'
            : 'Bring in your part files to repair, cut, hollow, label and measure them. Everything is processed on this computer and nothing is uploaded.'}
        </p>
        <div className="welcome-actions">
          <button className="btn primary hero" onClick={onOpen}>
            {Icon.open}
            {build ? 'Add files' : 'Open files'}
          </button>
          <span className="marker">or drop them right here</span>
          <img className="doodle" src={plane} alt="" />
        </div>
        <span className="formats">{formats.map((e) => e.toUpperCase()).join(' · ')}</span>
        <ol className="welcome-steps">
          <li>
            <b>Open</b>
            One file, several, or a whole folder.
          </li>
          <li>
            <b>Prepare</b>
            Pick a tool from the row at the top. Its settings open on the right.
          </li>
          <li>
            <b>Build</b>
            Send the parts to Build generation to nest and support them.
          </li>
        </ol>
        <p className="hint">
          Looking for a function? Press <kbd>Ctrl</kbd> <kbd>K</kbd> and type its name.
        </p>
      </div>
    </div>
  );
}

import type { Part } from '../../state/types';

/**
 * Step through a list of parts: ‹ and › go to the previous / next one, the
 * list in the middle jumps straight to any of them. `current` may be missing
 * (nothing chosen yet): the list then shows `placeholder`.
 */
export function PartPager({ parts, current, onPick, note, placeholder }: { parts: Part[]; current?: string; onPick: (id: string) => void; note?: string; placeholder?: string }) {
  const at = parts.findIndex((p) => p.id === current);
  const step = (d: number) => onPick(parts[at < 0 ? (d > 0 ? 0 : parts.length - 1) : (at + d + parts.length) % parts.length].id);
  return (
    <div className="info-pager">
      <div className="info-pager-row">
        <button className="step-btn" onClick={() => step(-1)} title="Previous part" aria-label="Previous part">
          ‹
        </button>
        <select className="tb-select" aria-label="Part" title="Switch to another part" value={at < 0 ? '' : current} onChange={(e) => e.target.value && onPick(e.target.value)}>
          {at < 0 && <option value="">{placeholder ?? 'Choose a part'}</option>}
          {parts.map((p, i) => (
            <option key={p.id} value={p.id}>
              {i + 1}. {p.name}
            </option>
          ))}
        </select>
        <button className="step-btn" onClick={() => step(1)} title="Next part" aria-label="Next part">
          ›
        </button>
      </div>
      <span className="info-pager-note">
        {at < 0 ? `${parts.length} parts` : `Part ${at + 1} of ${parts.length}`}
        {note ? ` ${note}` : ''}
      </span>
    </div>
  );
}

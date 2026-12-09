import type { ReactNode } from 'react';

const P = (d: ReactNode) => (
  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    {d}
  </svg>
);

export const Icon = {
  open: P(<><path d="M3 7h6l2 2h10v10H3z" /><path d="M12 12v5M9.5 14.5 12 12l2.5 2.5" /></>),
  export: P(<><path d="M12 3v12M7 8l5-5 5 5" /><path d="M4 15v5h16v-5" /></>),
  undo: P(<><path d="M9 14 4 9l5-5" /><path d="M4 9h11a5 5 0 0 1 0 10h-4" /></>),
  redo: P(<><path d="m15 14 5-5-5-5" /><path d="M20 9H9a5 5 0 0 0 0 10h4" /></>),
  move: P(<><path d="M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3" /></>),
  rotate: P(<><path d="M20 12a8 8 0 1 1-2.3-5.7" /><path d="M20 4v5h-5" /></>),
  fit: P(<><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /><rect x="8" y="8" width="8" height="8" rx="1" /></>),
  eye: P(<><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></>),
  eyeOff: P(<><path d="M3 3l18 18" /><path d="M10.6 5.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4M6.6 6.6C3.7 8.4 2 12 2 12s3.5 7 10 7a10 10 0 0 0 5.4-1.6" /></>),
  lock: P(<><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></>),
  unlock: P(<><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 7.5-2" /></>),
  trash: P(<><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" /></>),
  copy: P(<><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V4H4v12h4" /></>),
  clip: P(<><path d="M3 12h18" strokeDasharray="3 2" /><path d="M6 12V6h12v6" /></>),
  cut: P(<><circle cx="6" cy="18" r="3" /><circle cx="18" cy="18" r="3" /><path d="M8 16 20 4M16 16 4 4" /></>),
  repair: P(<><path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z" /></>),
  hollow: P(<><rect x="3" y="3" width="18" height="18" rx="2" /><rect x="8" y="8" width="8" height="8" rx="1" strokeDasharray="2 2" /></>),
  perforate: P(<><rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="8" cy="8" r="1.5" /><circle cx="16" cy="8" r="1.5" /><circle cx="8" cy="16" r="1.5" /><circle cx="16" cy="16" r="1.5" /><circle cx="12" cy="12" r="1.5" /></>),
  extrude: P(<><path d="M4 16l8 4 8-4M4 16V12l8 4 8-4v4" /><path d="M12 12V3M9 6l3-3 3 3" /></>),
  transform: P(<><path d="M5 19 19 5M14 5h5v5M5 14v5h5" /></>),
  drop: P(<><path d="M3 20h18" /><path d="M12 3v11" /><path d="m7.5 10 4.5 5 4.5-5" /></>),
  layflat: P(<><path d="M3 20h18" /><path d="M7 16 12 6l5 10z" /></>),
  help: P(<><circle cx="12" cy="12" r="9" /><path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14M12 17.5v.01" /></>),
  close: P(<path d="M6 6l12 12M18 6 6 18" />),
  grid: P(<><path d="M3 9h18M3 15h18M9 3v18M15 3v18" /></>),
  label: P(<><path d="M4 7V4h16v3M12 4v16M9 20h6" /></>),
  texture: P(<><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M3 9l6-6M3 15 15 3M3 21 21 3M9 21l12-12M15 21l6-6" /></>),
  measure: P(<><path d="M3 17 17 3l4 4L7 21z" /><path d="M7 13l2 2M10 10l2 2M13 7l2 2" /></>),
  zoomArea: P(<><rect x="3" y="3" width="12" height="12" rx="1" strokeDasharray="3 2" /><circle cx="16" cy="16" r="3.5" /><path d="m19 19 2.5 2.5" /></>),
  align: P(<><path d="M4 3v18" /><rect x="7" y="6" width="12" height="4" rx="1" /><rect x="7" y="14" width="8" height="4" rx="1" /></>),
  props: P(<><path d="M3 4h18M3 20h18" /><path d="M7 4v16M12 4v16M17 4v16" /></>),
  dimensions: P(<><rect x="6" y="6" width="12" height="12" rx="1" /><path d="M6 3v2M18 3v2M6 4h12M21 6h-2M21 18h-2M20 6v12" /></>),
  report: P(<><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 9h18M3 14h18M9 9v11M15 9v11" /></>),
  hand: P(<><path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V12" /><path d="M11 11V4a1.5 1.5 0 0 1 3 0v7" /><path d="M14 11V5.5a1.5 1.5 0 0 1 3 0V13" /><path d="M8 13V9.5a1.5 1.5 0 0 0-3 0V14a7 7 0 0 0 7 7h1a6 6 0 0 0 6-6v-5a1.5 1.5 0 0 0-3 0" /></>),
  fillet: P(<><path d="M4 20V12a8 8 0 0 1 8-8h8" /><path d="M4 20h16" strokeDasharray="2 2" /></>),
  supports: P(<><path d="M3 8h18" /><path d="M6 8v12M10 8v12M14 8v12M18 8v12" strokeDasharray="2 1.5" /><path d="M3 20h18" /></>),
  offset: P(<><path d="M4 20V10a6 6 0 0 1 6-6h10" /><path d="M8 20v-9a3 3 0 0 1 3-3h9" strokeDasharray="2 2" /></>),
  transparency: P(<><circle cx="12" cy="12" r="8.5" /><path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor" fillOpacity=".35" /></>),
  cursor: P(<path d="M5 3l14 7-6 1.8L10 18z" />),
  arrange: P(<><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></>),
  mould: P(<><rect x="3" y="5" width="18" height="14" rx="1.5" /><path d="M3 12h18" strokeDasharray="2 2" /><path d="M9 9h6v6H9z" /></>),
  boolean: P(<><circle cx="9" cy="10" r="6" /><circle cx="15" cy="14" r="6" /></>),
  lattice: P(<><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M3 9h18M3 15h18M9 3v18M15 3v18" /><path d="M3 3l18 18M21 3 3 21" strokeOpacity=".45" /></>),
  shapes: P(<><path d="M3 13l4-2 4 2v5l-4 2-4-2z" /><circle cx="17" cy="7" r="4" /><path d="M14 21l3-6 3 6z" /></>),
  // a clock with a back arrow
  history: P(<><path d="M3.5 12a8.5 8.5 0 1 0 2.5-6" /><path d="M3 4v4h4" /><path d="M12 7.5V12l3 2" /></>),
  // a brush marking triangles
  brush: P(<><path d="M3 21l6-2 10-10-4-4L5 15z" /><path d="M13 7l4 4" /><path d="M3 21l2-6" /></>),
  // a triangle mesh: half coarse, half fine
  remesh: P(<><path d="M3 20h18L12 4z" /><path d="M7.5 12h9M12 20l-4.5-8M12 20l4.5-8" /><path d="M9.75 16h4.5M12 12l-2.25 4M12 12l2.25 4" strokeOpacity=".6" /></>),
  // a curved sheet (dashed) above a solid slab with the same curved top
  solidify: P(<><path d="M3 7c4-3 14-3 18 0" strokeDasharray="2.5 2" /><path d="M3 12c4-3 14-3 18 0v7H3z" /></>),
  wrap: P(<><path d="M7 9l3-3h4l2 3v6l-3 3h-4l-2-3z" /><path d="M5 8a8 8 0 0 1 14 0c2 3 2 7-1 10a8 8 0 0 1-12 0c-3-3-3-7-1-10z" strokeDasharray="3 2" /></>),
  theme: P(<><path d="M12 3a9 9 0 1 0 0 18c1.1 0 1.6-.9 1.2-1.8-.5-1-.1-2.2 1.1-2.2H17a4 4 0 0 0 4-4c0-5.5-4-10-9-10z" /><circle cx="7.5" cy="11" r="1.2" /><circle cx="10" cy="7" r="1.2" /><circle cx="15" cy="7.5" r="1.2" /></>),
  warning: P(<><path d="M12 3 2 20h20z" /><path d="M12 9.5v5M12 17.5v.01" /></>),
  // bottle outline: neck, shoulders, body
  bottleEmpty: P(<path d="M10 2h4v4l3 3v12a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V9l3-3z" />),
  bottleFull: P(<><path d="M10 2h4v4l3 3v12a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V9l3-3z" /><path d="M7.5 11.5h9V21a.5.5 0 0 1-.5.5H8a.5.5 0 0 1-.5-.5z" fill="currentColor" stroke="none" /></>),
  bottleStriped: P(<><path d="M10 2h4v4l3 3v12a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V9l3-3z" /><path d="M7 12h10M7 15h10M7 18h10" /></>),
  printer: P(<><path d="M7 9V3h10v6" /><rect x="3" y="9" width="18" height="8" rx="2" /><path d="M7 14h10v7H7z" /><path d="M17.5 12h.01" /></>),
  rotLock: P(<><path d="M20 11a8 8 0 1 0-2.3 5.7" /><path d="M20 4v5h-5" /><rect x="9" y="11" width="6" height="5" rx="1" /><path d="M10.5 11V9.5a1.5 1.5 0 0 1 3 0V11" /></>),
  search: P(<><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4.5 4.5" /></>),
  camera: P(<><path d="M4 8h3l1.6-2.4h6.8L17 8h3v11H4z" /><circle cx="12" cy="13.2" r="3.4" /></>),
  cube: P(<><path d="M12 2 3 7v10l9 5 9-5V7z" /><path d="M3 7l9 5 9-5M12 12v10" /></>),
};

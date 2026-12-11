/**
 * Keyboard shortcuts that the user can change. The choices are kept in the
 * browser (localStorage), so every computer / browser profile has its own.
 */
import { useSyncExternalStore } from 'react';

export interface KeyAction {
  id: string;
  label: string;
  group: 'File' | 'Edit' | 'Move' | 'View' | 'Tools';
  /** the keys it has when nothing was changed */
  keys: string[];
}

const A = (id: string, label: string, group: KeyAction['group'], ...keys: string[]): KeyAction => ({ id, label, group, keys });

export const KEY_ACTIONS: KeyAction[] = [
  A('open', 'Open files', 'File', 'Ctrl+O'),
  A('export', 'Export', 'File', 'Ctrl+E'),
  A('search', 'Search all functions', 'File', 'Ctrl+K', '/'),
  A('help', 'Keyboard shortcuts (this window)', 'File', '?'),
  A('undo', 'Undo', 'Edit', 'Ctrl+Z'),
  A('redo', 'Redo', 'Edit', 'Ctrl+Shift+Z', 'Ctrl+Y'),
  A('selectAll', 'Select all', 'Edit', 'Ctrl+A'),
  A('duplicate', 'Duplicate selected', 'Edit', 'Ctrl+D'),
  A('toggleVisible', 'Hide / show selected', 'Edit', 'V'),
  A('hideOthers', 'Hide all parts except the selected / show all', 'Edit', 'Shift+V'),
  A('move', 'Move gizmo', 'Move', 'W'),
  A('rotate', 'Rotate gizmo', 'Move', 'Q'),
  A('place', 'Pick and place (drag parts)', 'Move', 'Y'),
  A('layflat', 'Lay flat (click a face)', 'Move', 'F'),
  A('drop', 'Drop to bed', 'Move', 'B'),
  A('center', 'Centre on origin', 'Move', 'Shift+C'),
  A('fit', 'Fit all to view', 'View', 'Home'),
  A('fitSel', 'Fit selection', 'View', 'Shift+F'),
  A('zoomArea', 'Zoom to area', 'View', 'Z'),
  A('viewTop', 'Top view', 'View', '1'),
  A('viewFront', 'Front view', 'View', '2'),
  A('viewSide', 'Right view', 'View', '3'),
  A('viewIso', 'Iso view', 'View', '4'),
  A('ortho', 'Perspective / orthographic', 'View', 'O'),
  A('display', 'Cycle display mode', 'View', 'M'),
  A('grid', 'Toggle grid', 'View', 'G'),
  A('tool:transform', 'Transform', 'Tools', 'T'),
  A('tool:align', 'Align', 'Tools', 'A'),
  A('tool:repair', 'Repair', 'Tools', 'R'),
  A('tool:clip', 'Section clip', 'Tools', 'C'),
  A('tool:cut', 'Cut', 'Tools', 'X'),
  A('tool:hollow', 'Hollow', 'Tools', 'H'),
  A('tool:perforate', 'Perforate', 'Tools', 'P'),
  A('tool:extrude', 'Extrude', 'Tools', 'E'),
  A('tool:offset', 'Offset', 'Tools', 'U'),
  A('tool:label', 'Label', 'Tools', 'L'),
  A('tool:texture', 'Texture', 'Tools', 'K'),
  A('tool:props', 'Props', 'Tools', 'S'),
  A('tool:measure', 'Measure', 'Tools', 'D'),
  A('tool:dimensions', 'Dimensions', 'Tools', 'I'),
  A('tool:report', 'Report', 'Tools', 'N'),
];

const STORE_KEY = 'autonest.shortcuts';
/** keys that keep their fixed meaning and cannot be given to a function */
const FIXED = new Set(['Esc', 'Enter', 'Del', 'Backspace', 'Tab', 'Up', 'Down', 'Left', 'Right']);
const NAMES: Record<string, string> = {
  Escape: 'Esc', Delete: 'Del', ' ': 'Space', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
};

/** the user's own keys: action id → key ('' = no key); actions not listed keep their defaults */
let custom: Record<string, string> = load();
let byCombo = index();
let version = 0;
const listeners = new Set<() => void>();

function load(): Record<string, string> {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}');
    const out: Record<string, string> = {};
    for (const a of KEY_ACTIONS) if (typeof raw?.[a.id] === 'string') out[a.id] = raw[a.id];
    return out;
  } catch {
    return {};
  }
}

function index(): Map<string, string> {
  const m = new Map<string, string>();
  for (const a of KEY_ACTIONS) for (const k of keysOf(a.id)) if (!m.has(k)) m.set(k, a.id);
  return m;
}

function changed() {
  byCombo = index();
  version++;
  try {
    if (Object.keys(custom).length) localStorage.setItem(STORE_KEY, JSON.stringify(custom));
    else localStorage.removeItem(STORE_KEY);
  } catch {
    // no storage (private window): the keys hold until the page is closed
  }
  listeners.forEach((f) => f());
}

/** The keys of a function now (empty: none). */
export function keysOf(id: string): string[] {
  const c = custom[id];
  if (c !== undefined) return c ? [c] : [];
  return KEY_ACTIONS.find((a) => a.id === id)?.keys ?? [];
}

export const isCustom = (id: string) => custom[id] !== undefined;
export const anyCustom = () => Object.keys(custom).length > 0;

/**
 * A key press as text: "Ctrl+Shift+Z", "F", "Shift+V", "?", "Home", "F2".
 * Null for a modifier on its own.
 */
export function comboOf(e: KeyboardEvent): string | null {
  if (['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'Dead', 'Unidentified', 'Process'].includes(e.key)) return null;
  let key = NAMES[e.key] ?? e.key;
  const sign = key.length === 1 && !/[a-z0-9]/i.test(key);
  if (key.length === 1) key = key.toUpperCase();
  // a sign such as ? already says that Shift is held
  return `${e.ctrlKey || e.metaKey ? 'Ctrl+' : ''}${e.altKey ? 'Alt+' : ''}${e.shiftKey && !sign ? 'Shift+' : ''}${key}`;
}

/** The function a key press runs, if any. */
export function actionFor(e: KeyboardEvent): string | undefined {
  const c = comboOf(e);
  return c ? byCombo.get(c) : undefined;
}

/**
 * Give a function a key ('' = none). A key that another function had is taken
 * from it; the name of that function is returned so the user can be told.
 * Returns an error text for keys that cannot be used.
 */
export function setKey(id: string, combo: string): { error?: string; taken?: string } {
  if (combo && FIXED.has(combo.split('+').pop()!)) return { error: `${combo} keeps its own meaning and cannot be used` };
  let taken: string | undefined;
  if (combo) {
    for (const a of KEY_ACTIONS) {
      if (a.id === id || !keysOf(a.id).includes(combo)) continue;
      const rest = keysOf(a.id).filter((k) => k !== combo);
      custom[a.id] = rest[0] ?? '';
      taken = a.label;
    }
  }
  custom[id] = combo;
  tidy();
  changed();
  return { taken };
}

/** an entry equal to the single default is no change */
function tidy() {
  for (const a of KEY_ACTIONS) if (a.keys.length === 1 && custom[a.id] === a.keys[0]) delete custom[a.id];
}

/** Back to the default keys: one function, or all of them. A default that is in use elsewhere is taken back. */
export function resetKey(id?: string) {
  if (!id) custom = {};
  else {
    delete custom[id];
    const mine = KEY_ACTIONS.find((a) => a.id === id)?.keys ?? [];
    for (const a of KEY_ACTIONS) if (a.id !== id && custom[a.id] && mine.includes(custom[a.id])) custom[a.id] = '';
  }
  changed();
}

/** The shortcuts as a file to carry to another computer or browser: every function with its keys. */
export function exportKeys(): string {
  const keys: Record<string, string[]> = {};
  for (const a of KEY_ACTIONS) keys[a.id] = keysOf(a.id);
  return JSON.stringify({ app: 'autonest-shortcuts', version: 1, keys }, null, 2);
}

/**
 * Take the shortcuts from an exported file; they replace the ones in use.
 * Functions the file does not name keep their default keys; a key named twice
 * stays with the first function. Returns how many functions differ from the
 * defaults, or an error text when the file is not a shortcuts file.
 */
export function importKeys(text: string): { changed?: number; error?: string } {
  let data: { app?: unknown; keys?: unknown };
  try {
    data = JSON.parse(text);
  } catch {
    return { error: 'This is not a shortcuts file (it cannot be read)' };
  }
  const keys = data?.keys;
  if (data?.app !== 'autonest-shortcuts' || !keys || typeof keys !== 'object') return { error: 'This is not a shortcuts file' };
  const next: Record<string, string> = {};
  const used = new Set<string>();
  const valid = (k: unknown): k is string => typeof k === 'string' && k.length > 0 && k.length <= 24 && !FIXED.has(k.split('+').pop()!);
  // functions the file names first, so that their keys win over defaults of the others
  const named = KEY_ACTIONS.filter((a) => Array.isArray((keys as Record<string, unknown>)[a.id]));
  for (const a of named) {
    const list = ((keys as Record<string, unknown[]>)[a.id]).filter(valid).filter((k) => !used.has(k));
    list.forEach((k) => used.add(k));
    const same = list.length === a.keys.length && list.every((k, i) => k === a.keys[i]);
    if (!same) next[a.id] = list[0] ?? '';
    // only one own key is kept per function: free the others again
    if (!same) list.slice(1).forEach((k) => used.delete(k));
  }
  for (const a of KEY_ACTIONS) {
    if (named.includes(a)) continue;
    const rest = a.keys.filter((k) => !used.has(k));
    if (rest.length !== a.keys.length) next[a.id] = rest[0] ?? '';
    (next[a.id] !== undefined ? [next[a.id]] : a.keys).filter(Boolean).forEach((k) => used.add(k));
  }
  custom = next;
  tidy();
  changed();
  return { changed: Object.keys(custom).length };
}

const defaultOwner = new Map<string, string>();
for (const a of KEY_ACTIONS) for (const k of a.keys) defaultOwner.set(k, a.id);

const KEYNAME = '(?:(?:Ctrl|Shift|Alt)\\+)*(?:[A-Z0-9?/]|Home|Del)';
const IN_TEXT = new RegExp(`\\s*\\((${KEYNAME}(?:\\s*(?:/|or)\\s*${KEYNAME})*)\\)`, 'g');

/** Default keys ("C / X", "Ctrl+K or /") as the keys in use now; '' when the functions have none. */
export function currentKeys(defaults: string): string {
  const out: string[] = [];
  for (const k of defaults.split(/\s+(?:\/|or)\s+/).map((x) => x.trim()).filter(Boolean)) {
    const id = defaultOwner.get(k);
    for (const c of id ? keysOf(id) : [k]) if (!out.includes(c)) out.push(c);
  }
  return out.join(' / ');
}

/** A tooltip that names default keys in brackets, "Drop to bed (B)", with the keys in use now. */
export function tip(text: string): string {
  if (!anyCustom()) return text;
  return text.replace(IN_TEXT, (_m, keys: string) => {
    const now = currentKeys(keys);
    return now ? ` (${now})` : '';
  });
}

const subscribe = (f: () => void) => {
  listeners.add(f);
  return () => listeners.delete(f);
};

/** Re-renders a component when the shortcuts change; returns `tip`. */
export function useKeys(): typeof tip {
  useSyncExternalStore(subscribe, () => version, () => 0);
  return tip;
}

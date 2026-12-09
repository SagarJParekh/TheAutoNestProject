/**
 * Appearance: interface theme (paper / ink), text size and the 3D viewport background.
 * Remembered per browser.
 */
export interface Appearance {
  ui: 'dark' | 'light';
  /** id of a background preset, or 'custom' */
  background: string;
  /** colour used when background is 'custom' */
  custom: string;
  /** every selected part is drawn in this one colour */
  selection: string;
  /** size of the interface text and controls (the 3D view is not scaled) */
  textSize: TextSize;
}

export type TextSize = 'smaller' | 'small' | 'standard' | 'large' | 'larger';
export const TEXT_SIZES: { value: TextSize; label: string; zoom: number }[] = [
  { value: 'smaller', label: 'Smaller', zoom: 0.8 },
  { value: 'small', label: 'Small', zoom: 0.9 },
  { value: 'standard', label: 'Standard', zoom: 1 },
  { value: 'large', label: 'Large', zoom: 1.12 },
  { value: 'larger', label: 'Larger', zoom: 1.25 },
];

export interface BackgroundPreset {
  id: string;
  label: string;
  /** CSS background for the viewport (behind the transparent WebGL canvas) */
  css: string;
  /** light backgrounds get darker grid lines */
  light: boolean;
}

/** Flat colours only (no gradients), led by the brand's paper and ink. */
export const BACKGROUNDS: BackgroundPreset[] = [
  { id: 'paper', label: 'Paper', css: '#f3efe6', light: true },
  { id: 'white', label: 'White', css: '#ffffff', light: true },
  { id: 'sky', label: 'Sky', css: '#e6f3fc', light: true },
  { id: 'grey', label: 'Light grey', css: '#d9dce1', light: true },
  { id: 'ink', label: 'Ink', css: '#0b0b0c', light: false },
  { id: 'studio', label: 'Studio dark', css: '#1b1e24', light: false },
  { id: 'navy', label: 'Navy', css: '#0e2a3f', light: false },
  { id: 'black', label: 'Black', css: '#000000', light: false },
];

/** Selected parts: a medium grey (no part colour is grey, so a selection always stands out). */
export const SELECTION_GREY = '#b3b8bf';
/** Selection colours used before (light blue, then a darker grey); settings still holding one move to the grey. */
const OLD_SELECTIONS = ['#cfe8ff', '#8e949c'];

export const DEFAULT_APPEARANCE: Appearance = { ui: 'light', background: 'paper', custom: '#2a3140', selection: SELECTION_GREY, textSize: 'standard' };

// v2: the Imaginarium theme. Settings saved before it start again from the new defaults.
const KEY = 'autonest.appearance.v2';

export function loadAppearance(): Appearance {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const a = { ...DEFAULT_APPEARANCE, ...JSON.parse(raw) } as Appearance;
      if (OLD_SELECTIONS.includes(a.selection?.toLowerCase())) a.selection = SELECTION_GREY;
      return a;
    }
  } catch {
    // storage blocked: use defaults
  }
  return DEFAULT_APPEARANCE;
}

export function saveAppearance(a: Appearance) {
  try {
    localStorage.setItem(KEY, JSON.stringify(a));
  } catch {
    // ignore
  }
}

/** Relative luminance of a #rrggbb colour, 0..1. */
function luminance(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return 0;
  const n = parseInt(m[1], 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

/** The CSS background and whether it is light, for the current appearance. */
export function viewportBackground(a: Appearance): { css: string; light: boolean } {
  if (a.background === 'custom') return { css: a.custom, light: luminance(a.custom) > 0.35 };
  const p = BACKGROUNDS.find((b) => b.id === a.background) ?? BACKGROUNDS[0];
  return { css: p.css, light: p.light };
}

export function applyUiTheme(a: Appearance) {
  const root = document.documentElement;
  root.dataset.theme = a.ui;
  root.style.setProperty('--ui-zoom', String(TEXT_SIZES.find((t) => t.value === a.textSize)?.zoom ?? 1));
}

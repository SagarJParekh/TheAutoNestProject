/** Length units for showing dimensions (the model itself is always in millimetres). */
export type LengthUnit = 'mm' | 'cm' | 'm' | 'in' | 'ft';

export const LENGTH_UNITS: { id: LengthUnit; label: string; mm: number; digits: number; title: string }[] = [
  { id: 'mm', label: 'mm', mm: 1, digits: 2, title: 'Millimetres' },
  { id: 'cm', label: 'cm', mm: 10, digits: 3, title: 'Centimetres' },
  { id: 'm', label: 'm', mm: 1000, digits: 4, title: 'Metres' },
  { id: 'in', label: 'in', mm: 25.4, digits: 3, title: 'Inches (25.4 mm)' },
  { id: 'ft', label: 'ft', mm: 304.8, digits: 4, title: 'Feet (304.8 mm)' },
];

export const unitInfo = (u: LengthUnit | undefined) => LENGTH_UNITS.find((x) => x.id === u) ?? LENGTH_UNITS[0];

const num = (v: number, d: number) => (Math.abs(v) < 0.5 * 10 ** -d ? 0 : v).toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d });

/** A length in mm, as a number in the unit (no unit name). */
export const lengthIn = (mm: number, u: LengthUnit | undefined) => num(mm / unitInfo(u).mm, unitInfo(u).digits);
/** A length in mm, with the unit: "12.70 mm", "0.500 in". */
export const fmtLength = (mm: number, u: LengthUnit | undefined) => `${lengthIn(mm, u)} ${unitInfo(u).label}`;
/** An area in mm², in the unit squared. */
export const fmtArea = (mm2: number, u: LengthUnit | undefined) => `${num(mm2 / unitInfo(u).mm ** 2, unitInfo(u).digits)} ${unitInfo(u).label}²`;
/** A volume in mm³, in the unit cubed. */
export const fmtVolume = (mm3: number, u: LengthUnit | undefined) => `${num(mm3 / unitInfo(u).mm ** 3, unitInfo(u).digits + (u === 'mm' || !u ? 0 : 1))} ${unitInfo(u).label}³`;

/** How dimension labels look on the part, like subtitle styles. */
export type LabelStyle = 'classic' | 'boxed' | 'outline' | 'yellow' | 'shadow';
export type LabelSize = 'small' | 'medium' | 'large';

export const LABEL_STYLES: { id: LabelStyle; label: string; title: string }[] = [
  { id: 'classic', label: 'Classic', title: 'Yellow text in a dark box with a yellow frame' },
  { id: 'boxed', label: 'Boxed', title: 'White text on a see-through black box, like streaming subtitles' },
  { id: 'outline', label: 'Outline', title: 'White text with a black outline, no box' },
  { id: 'yellow', label: 'Yellow', title: 'Yellow text with a black outline, like DVD subtitles' },
  { id: 'shadow', label: 'Shadow', title: 'White text with a soft drop shadow, no box' },
];

export const LABEL_SIZES: { id: LabelSize; label: string; scale: number }[] = [
  { id: 'small', label: 'S', scale: 0.8 },
  { id: 'medium', label: 'M', scale: 1 },
  { id: 'large', label: 'L', scale: 1.35 },
];

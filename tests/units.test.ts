import { describe, expect, it } from 'vitest';
import { fmtArea, fmtLength, fmtVolume, lengthIn } from '../src/state/units';

describe('dimension units', () => {
  it('shows lengths in mm, cm, m, inches and feet', () => {
    expect(fmtLength(25.4, 'mm')).toBe('25.40 mm');
    expect(fmtLength(25.4, 'cm')).toBe('2.540 cm');
    expect(fmtLength(1234.5, 'm')).toBe('1.2345 m');
    expect(fmtLength(25.4, 'in')).toBe('1.000 in');
    expect(fmtLength(304.8, 'ft')).toBe('1.0000 ft');
    expect(lengthIn(12.7, 'in')).toBe('0.500');
    // older settings without a unit: millimetres
    expect(fmtLength(5, undefined)).toBe('5.00 mm');
  });
  it('converts areas and volumes by the square and cube of the unit', () => {
    expect(fmtArea(645.16, 'in')).toBe('1.000 in²');
    expect(fmtVolume(1000, 'cm')).toBe('1.0000 cm³');
    expect(fmtVolume(16387.064, 'in')).toBe('1.0000 in³');
    expect(fmtVolume(1500, 'mm')).toBe('1,500.00 mm³');
  });
});

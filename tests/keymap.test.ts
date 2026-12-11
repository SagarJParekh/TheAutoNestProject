import { beforeEach, describe, expect, it } from 'vitest';
import { actionFor, comboOf, currentKeys, exportKeys, importKeys, isCustom, keysOf, resetKey, setKey, tip } from '../src/ui/keymap';

const press = (key: string, mods: Partial<Record<'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey', boolean>> = {}) =>
  ({ key, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...mods }) as KeyboardEvent;

describe('changeable keyboard shortcuts', () => {
  beforeEach(() => resetKey());

  it('names key presses', () => {
    expect(comboOf(press('t'))).toBe('T');
    expect(comboOf(press('Z', { ctrlKey: true, shiftKey: true }))).toBe('Ctrl+Shift+Z');
    expect(comboOf(press('?', { shiftKey: true }))).toBe('?');
    expect(comboOf(press('Shift', { shiftKey: true }))).toBeNull();
    expect(comboOf(press('F2', { altKey: true }))).toBe('Alt+F2');
  });

  it('runs the default keys', () => {
    expect(actionFor(press('t'))).toBe('tool:transform');
    expect(actionFor(press('y', { ctrlKey: true }))).toBe('redo');
    expect(actionFor(press('/'))).toBe('search');
    expect(actionFor(press('V', { shiftKey: true }))).toBe('hideOthers');
    expect(actionFor(press('j'))).toBeUndefined();
  });

  it('gives a function a new key and frees the old one', () => {
    expect(setKey('drop', 'J')).toEqual({ taken: undefined });
    expect(actionFor(press('j'))).toBe('drop');
    expect(actionFor(press('b'))).toBeUndefined();
    expect(tip('Drop to bed (B)')).toBe('Drop to bed (J)');
    expect(isCustom('drop')).toBe(true);
    resetKey('drop');
    expect(keysOf('drop')).toEqual(['B']);
  });

  it('takes a key from the function that had it', () => {
    const r = setKey('tool:hollow', 'T');
    expect(r.taken).toBe('Transform');
    expect(actionFor(press('t'))).toBe('tool:hollow');
    expect(keysOf('tool:transform')).toEqual([]);
    expect(tip('Transform (T)')).toBe('Transform');
    expect(currentKeys('C / X')).toBe('C / X');
    // one of two default keys taken: the other stays
    setKey('grid', '/');
    expect(keysOf('search')).toEqual(['Ctrl+K']);
    expect(tip('Find (Ctrl+K or /)')).toBe('Find (Ctrl+K)');
  });

  it('refuses keys with a fixed meaning and leaves axis names alone', () => {
    expect(setKey('drop', 'Esc').error).toBeTruthy();
    expect(setKey('drop', 'Shift+Enter').error).toBeTruthy();
    expect(keysOf('drop')).toEqual(['B']);
    expect(tip('Mirror (X)')).toBe('Mirror (X)');
  });

  it('clears a key', () => {
    setKey('grid', '');
    expect(actionFor(press('g'))).toBeUndefined();
    resetKey();
    expect(actionFor(press('g'))).toBe('grid');
  });

  it('exports the shortcuts and imports them again', () => {
    setKey('drop', 'J');
    setKey('tool:hollow', 'T'); // Transform loses T
    setKey('grid', '');
    const file = exportKeys();
    resetKey();
    expect(importKeys(file)).toEqual({ changed: 4 });
    expect(keysOf('drop')).toEqual(['J']);
    expect(keysOf('tool:hollow')).toEqual(['T']);
    expect(keysOf('tool:transform')).toEqual([]);
    expect(keysOf('grid')).toEqual([]);
    expect(keysOf('redo')).toEqual(['Ctrl+Shift+Z', 'Ctrl+Y']);
    expect(exportKeys()).toBe(file);
  });

  it('import: refuses other files, skips bad keys, keeps one function per key', () => {
    setKey('drop', 'J');
    expect(importKeys('hello').error).toBeTruthy();
    expect(importKeys('{"keys":{}}').error).toBeTruthy();
    expect(keysOf('drop')).toEqual(['J']);
    const r = importKeys(JSON.stringify({ app: 'autonest-shortcuts', version: 1, keys: { drop: ['Esc', 'G'], 'tool:cut': ['G'], nothing: ['Q'], grid: 5 } }));
    expect(r.error).toBeUndefined();
    expect(keysOf('drop')).toEqual(['G']);
    expect(keysOf('tool:cut')).toEqual([]);
    expect(keysOf('grid')).toEqual([]); // G went to Drop to bed
    expect(keysOf('rotate')).toEqual(['Q']);
    expect(actionFor(press('g'))).toBe('drop');
  });
});

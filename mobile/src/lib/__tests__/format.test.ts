import { capitalise, newId, plural, projectLine, safeFileName, stem } from '../format';

describe('format', () => {
  it('writes counts and the project line', () => {
    expect(plural(1, 'hold')).toBe('1 hold');
    expect(plural(3, 'attempt')).toBe('3 attempts');
    expect(capitalise('purple')).toBe('Purple');
    expect(projectLine({ colorLabel: 'purple', wallStyle: 'overhang', attempts: 3 })).toBe('Purple · Overhang · 3 attempts');
    expect(projectLine({ colorLabel: null, wallStyle: null, attempts: 0 })).toBe('Custom · 0 attempts');
    expect(projectLine({ colorLabel: 'red', wallStyle: 'slab', topOut: true, attempts: 1 })).toBe('Red · Slab · Top-out · 1 attempt');
  });

  it('makes file names from problem names without losing words after a dot', () => {
    expect(safeFileName('V3. Crimpy left')).toBe('V3.-Crimpy-left');
    expect(safeFileName('Purple · left')).toBe('Purple-left');
    expect(safeFileName('  ·  ')).toBe('problem');
  });

  it('makes distinct IDs and safe file stems', () => {
    expect(new Set(Array.from({ length: 50 }, newId)).size).toBe(50);
    expect(stem('IMG 0042.HEIC')).toBe('IMG-0042');
  });
});

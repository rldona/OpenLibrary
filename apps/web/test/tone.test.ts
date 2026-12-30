import { describe, expect, it } from 'vitest';
import { NEUTRAL_TONE, toneOf } from '../src/lib/tone';

const pixels = (...groups: [n: number, rgba: number[]][]) =>
  groups.flatMap(([n, rgba]) => Array.from({ length: n }, () => rgba).flat());

describe('toneOf', () => {
  it('keeps a dark colour as it is', () => {
    expect(toneOf(pixels([10, [40, 30, 90, 255]]))).toBe('#281e5a');
  });
  it('prefers a vivid colour to a little more grey', () => {
    expect(toneOf(pixels([12, [60, 60, 60, 255]], [10, [120, 10, 20, 255]]))).toBe('#780a14');
  });
  it('darkens a white cover until white text reads on it', () => {
    const v = parseInt(toneOf(pixels([10, [255, 255, 255, 255]])).slice(1, 3), 16);
    expect(v).toBeLessThan(0x5a);
    expect(v).toBeGreaterThan(0x40);
  });
  it('has a neutral one for nothing', () => {
    expect(toneOf(pixels([10, [255, 0, 0, 0]]))).toBe(NEUTRAL_TONE);
  });
});

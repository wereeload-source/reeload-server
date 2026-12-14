import { describe, expect, it } from 'vitest';
import { totalDue } from './client-totals.js';

describe('totalDue', () => {
  it('adds what is owed and ignores jobs without a price or paid extra', () => {
    expect(totalDue([1000.1, '2000.2', null, undefined, -500])).toBe(3000.3);
  });

  it('is zero with no jobs', () => {
    expect(totalDue([])).toBe(0);
  });
});

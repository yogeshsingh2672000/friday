import { describe, expect, it } from 'vitest';
import { evaluateArithmetic } from '../../../packages/tools/src/arithmetic.js';

describe('compute tool', () => {
  it.each([
    ['(12 * 7) + Math.sqrt(81)', 93],
    ['2 + 3 * 4 - 10 / 4', 11.5],
    ['10 - 4 - 3', 3],
    ['2 ** 3 ** 2', 512],
    ['-2 ** 2', -4],
    ['2 ** -1', 0.5],
    ['17 % 5', 2],
    ['1.5e3 + .5', 1500.5],
    ['max(1, 2, 3) * Math.PI', 3 * Math.PI],
    ['Math.log10(1000)', Math.log10(1000)],
  ])('%s', (expression, expected) => {
    expect(evaluateArithmetic(expression)).toBeCloseTo(expected, 10);
  });

  it.each([
    'process.exit()',
    'process.exit(1)',
    'Math.constructor(1)',
    'constructor(1)',
    'toString()',
    '__proto__',
    'globalThis',
    'Math.sqrt.constructor(1)',
    'Math.sqrt',
    '(() => 1)()',
    '1 +',
    '(1',
    '1 2',
    '',
    '1 / 0',
    '('.repeat(501),
  ])('refuses %s', (expression) => {
    expect(() => evaluateArithmetic(expression)).toThrow();
  });
});

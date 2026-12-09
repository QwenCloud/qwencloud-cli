import { describe, expect, it } from 'vitest';
import {
  addDecimals,
  decimal,
  divideDecimals,
  subtractDecimals,
} from '../../src/utils/benefit-values.js';

describe('benefit decimal values', () => {
  it.each([
    [0, '0'],
    ['0.000', '0'],
    [0.1, '0.1'],
    ['001.2300', '1.23'],
    ['900719925474099312345.0001', '900719925474099312345.0001'],
  ])('preserves an exact decimal for %s', (value, expected) => {
    expect(decimal(value)).toBe(expected);
  });

  it.each([null, undefined, '', '-', 'unknown', true, NaN, Infinity, -Infinity, 9007199254740992])(
    'keeps an invalid or unsafe value unknown: %s',
    (value) => {
      expect(decimal(value)).toBeNull();
    },
  );

  it('adds fractional and very large values without floating point loss', () => {
    expect(addDecimals(['0.1', '0.2'])).toBe('0.3');
    expect(addDecimals(['900719925474099312345', '0.0001'])).toBe('900719925474099312345.0001');
  });

  it('keeps an unknown contribution unknown instead of adding zero', () => {
    expect(addDecimals(['2', null])).toBeNull();
    expect(subtractDecimals('2', null)).toBeNull();
    expect(divideDecimals(null, '2')).toBeNull();
  });

  it('subtracts capacity before converting its display ratio', () => {
    expect(subtractDecimals('10000', '9826')).toBe('174');
    expect(divideDecimals('174', '10000')).toBe('0.0174');
    expect(subtractDecimals('44.466667', '0.000001')).toBe('44.466666');
  });

  it('retains a real zero and rejects division by zero', () => {
    expect(subtractDecimals('0.1', '0.1')).toBe('0');
    expect(divideDecimals('0', '3')).toBe('0');
    expect(divideDecimals('3', '0')).toBeNull();
  });

  it('keeps repeating decimal quotients unknown instead of claiming a truncated exact value', () => {
    expect(divideDecimals('1', '3')).toBeNull();
  });

  it('preserves terminating quotients beyond eighteen decimal places', () => {
    expect(divideDecimals('1', '100000000000000000000')).toBe('0.00000000000000000001');
    expect(divideDecimals('1', '1048576')).toBe('0.00000095367431640625');
  });
});

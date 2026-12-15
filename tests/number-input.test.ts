import { describe, expect, it } from 'vitest';
import { stripLeadingZeros } from '../client/src/utils/numberInput.js';

describe('stripLeadingZeros', () => {
  it('strips redundant leading zeros before positive integers', () => {
    expect(stripLeadingZeros('0600000')).toBe('600000');
    expect(stripLeadingZeros('0700000')).toBe('700000');
    expect(stripLeadingZeros('010000')).toBe('10000');
    expect(stripLeadingZeros('00042')).toBe('42');
  });

  it('collapses multiple zeros to a single zero', () => {
    expect(stripLeadingZeros('00')).toBe('0');
    expect(stripLeadingZeros('0000')).toBe('0');
    expect(stripLeadingZeros('0')).toBe('0');
  });

  it('preserves decimal values starting with zero', () => {
    expect(stripLeadingZeros('0.5')).toBe('0.5');
    expect(stripLeadingZeros('00.5')).toBe('0.5');
    expect(stripLeadingZeros('0.001')).toBe('0.001');
  });

  it('preserves negative signs while stripping redundant zeros', () => {
    expect(stripLeadingZeros('-0600')).toBe('-600');
    expect(stripLeadingZeros('-0.5')).toBe('-0.5');
    expect(stripLeadingZeros('-00.5')).toBe('-0.5');
    expect(stripLeadingZeros('-00')).toBe('-0');
  });

  it('leaves empty and already clean strings untouched', () => {
    expect(stripLeadingZeros('')).toBe('');
    expect(stripLeadingZeros('12701')).toBe('12701');
    expect(stripLeadingZeros('900')).toBe('900');
  });
});

/**
 * Verify that services can import the four model-mapper functions from the
 * module entry point.
 */
import { describe, it, expect } from 'vitest';
import * as ModelMapper from '../../../src/api/model-mapper/index.js';

describe('model-mapper bucket re-export integrity', () => {
  it('re-exports mapApiModelToModel as a function', () => {
    expect(typeof ModelMapper.mapApiModelToModel).toBe('function');
  });

  it('re-exports mapApiModelToModelDetail as a function', () => {
    expect(typeof ModelMapper.mapApiModelToModelDetail).toBe('function');
  });

  it('re-exports flattenApiModels as a function', () => {
    expect(typeof ModelMapper.flattenApiModels).toBe('function');
  });

  it('re-exports mapFqInstanceToQuota as a function', () => {
    expect(typeof ModelMapper.mapFqInstanceToQuota).toBe('function');
  });

  it('exposes all four model-mapper functions by name', () => {
    const exposed = Object.keys(ModelMapper).sort();
    const required = [
      'flattenApiModels',
      'mapApiModelToModel',
      'mapApiModelToModelDetail',
      'mapFqInstanceToQuota',
    ];
    for (const name of required) {
      expect(exposed).toContain(name);
    }
  });
});

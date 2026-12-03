import { describe, expect, it } from 'vitest';
import type { BillingFilterOptions } from '../../../src/types/billing-payg.js';
import { billingFilterValueError } from '../../../src/services/billing-filter-options.js';
import { buildBillingFilterValuesViewModel } from '../../../src/view-models/billing/filter-options.js';

const confirmedServices = [
  {
    code: 'sfm_inferenceHH_public_intl',
    sourceName: 'Happy Models',
    displayName: 'Happy Series Model',
  },
  {
    code: 'sfm_inferenceFunAudio_public_intl',
    sourceName: 'FunAudio Models',
    displayName: 'Fun Speech Model',
  },
  {
    code: 'sfm_inferenceWan_public_intl',
    sourceName: 'Wan Models',
    displayName: 'Wan Model',
  },
] as const;

describe('Service filter directory labels', () => {
  it.each(confirmedServices)(
    'uses the confirmed display name when $code is the API name',
    ({ code, displayName }) => {
      const data: BillingFilterOptions = { items: [{ code, name: code }] };
      expect(buildBillingFilterValuesViewModel(data, 'service').rows).toEqual([
        [code, displayName],
      ]);
      expect(data).toEqual({ items: [{ code, name: code }] });
    },
  );

  it.each(confirmedServices)(
    'uses the confirmed display name when $code has a readable API name',
    ({ code, sourceName, displayName }) => {
      const data: BillingFilterOptions = { items: [{ code, name: sourceName }] };
      expect(buildBillingFilterValuesViewModel(data, 'service').rows).toEqual([
        [code, displayName],
      ]);
      expect(data).toEqual({ items: [{ code, name: sourceName }] });
    },
  );

  it('preserves exact codes, response order, and unknown names without sorting or invention', () => {
    const data: BillingFilterOptions = {
      items: [
        { code: 'sfm_inferenceWan_public_intl', name: 'Wan Models' },
        {
          code: 'sfm_tokenplanextrausage_public_intl',
          name: 'Original international extra usage name',
        },
        { code: 'sfm_tokenplanextrausage_public_cn', name: 'Original extra usage name' },
        { code: 'sfm_inferenceHH_public_intl', name: 'Happy Models' },
        { code: 'sfm_inferenceFunAudio_public_intl', name: 'FunAudio Models' },
      ],
    };
    const before = structuredClone(data);
    expect(buildBillingFilterValuesViewModel(data, 'service').rows).toEqual([
      ['sfm_inferenceWan_public_intl', 'Wan Model'],
      ['sfm_tokenplanextrausage_public_intl', 'Original international extra usage name'],
      ['sfm_tokenplanextrausage_public_cn', 'Original extra usage name'],
      ['sfm_inferenceHH_public_intl', 'Happy Series Model'],
      ['sfm_inferenceFunAudio_public_intl', 'Fun Speech Model'],
    ]);
    expect(data).toEqual(before);
  });

  it.each(['sfm_tokenplanextrausage_public_cn', 'Original extra usage name'])(
    'preserves unknown product name %s',
    (name) => {
      const code = 'sfm_tokenplanextrausage_public_cn';
      expect(
        buildBillingFilterValuesViewModel({ items: [{ code, name }] }, 'service').rows,
      ).toEqual([[code, name]]);
    },
  );

  it.each([
    {
      name: 'sfm_tokenplanextrausage_public_intl',
      expectedHint:
        'Available values for --service:\n  "sfm_tokenplanextrausage_public_intl" ("sfm_tokenplanextrausage_public_intl")',
    },
    {
      name: 'Original international extra usage name',
      expectedHint:
        'Available values for --service:\n  "sfm_tokenplanextrausage_public_intl" ("Original international extra usage name")',
    },
  ])(
    'preserves unknown international product $name in rows and hints without mutating source',
    ({ name, expectedHint }) => {
      const code = 'sfm_tokenplanextrausage_public_intl';
      const available: BillingFilterOptions = { items: [{ code, name }] };
      const before = structuredClone(available);
      expect(buildBillingFilterValuesViewModel(available, 'service').rows).toEqual([[code, name]]);
      const error = billingFilterValueError('--service', ['invalid'], available);
      expect(error).toMatchObject({ code: 'INVALID_ARGUMENT', exitCode: 4 });
      expect(error.hint).toBe(expectedHint);
      expect(available).toEqual(before);
    },
  );

  it.each(['model', 'api-key', 'fee-type', 'production-step'] as const)(
    '%s does not apply service labels even when codes match known services',
    (dimension) => {
      const data: BillingFilterOptions = {
        items: [
          {
            code: 'sfm_inferenceHH_public_intl',
            name: 'Original dimension name',
            ...(dimension === 'api-key' ? { description: 'Key description' } : {}),
          },
          { code: 'sfm_inferenceFunAudio_public_intl', name: 'sfm_inferenceFunAudio_public_intl' },
        ],
      };
      expect(buildBillingFilterValuesViewModel(data, dimension).rows).toEqual([
        [
          'sfm_inferenceHH_public_intl',
          dimension === 'api-key' ? 'Key description' : 'Original dimension name',
        ],
        [
          'sfm_inferenceFunAudio_public_intl',
          dimension === 'api-key' ? '—' : 'sfm_inferenceFunAudio_public_intl',
        ],
      ]);
    },
  );

  it('does not apply Chinese product labels', () => {
    const code = 'sfm_inferenceHH_public_cn';
    expect(
      buildBillingFilterValuesViewModel({ items: [{ code, name: code }] }, 'service').rows,
    ).toEqual([[code, code]]);
  });

  it.each(['service', 'model', 'api-key', 'fee-type', 'production-step'] as const)(
    'keeps a successful empty %s directory empty without adding static products',
    (dimension) => {
      const data: BillingFilterOptions = { items: [] };
      const vm = buildBillingFilterValuesViewModel(data, dimension);
      expect(vm.rows).toEqual([]);
      expect(vm.emptyMessage).toBeTypeOf('string');
      expect(vm.emptyMessage.length).toBeGreaterThan(0);
      expect(data).toEqual({ items: [] });
    },
  );
});

describe('Service filter error labels', () => {
  it.each([
    { source: 'code', message: undefined },
    { source: 'name', message: undefined },
    { source: 'code', message: 'Ambiguous --service value "duplicate".' },
    { source: 'name', message: 'Ambiguous --service value "duplicate".' },
  ])(
    'uses display names for invalid or ambiguous services with $source while preserving error classification: $message',
    ({ source, message }) => {
      const available: BillingFilterOptions = {
        items: [
          ...confirmedServices.map(({ code, sourceName }) => ({
            code,
            name: source === 'code' ? code : sourceName,
          })),
          {
            code: 'sfm_tokenplanextrausage_public_intl',
            name: 'Original international extra usage name',
          },
          { code: 'sfm_tokenplanextrausage_public_cn', name: 'Original extra usage name' },
        ],
      };
      const before = structuredClone(available);
      const error = billingFilterValueError('--service', ['duplicate'], available, message);
      expect(error).toMatchObject({ code: 'INVALID_ARGUMENT', exitCode: 4 });
      if (message) expect(error.message).toBe(message);
      expect(error.hint).toBe(
        [
          'Available values for --service:',
          '  "sfm_inferenceHH_public_intl" ("Happy Series Model")',
          '  "sfm_inferenceFunAudio_public_intl" ("Fun Speech Model")',
          '  "sfm_inferenceWan_public_intl" ("Wan Model")',
          '  "sfm_tokenplanextrausage_public_intl" ("Original international extra usage name")',
          '  "sfm_tokenplanextrausage_public_cn" ("Original extra usage name")',
        ].join('\n'),
      );
      expect(available).toEqual(before);
    },
  );

  it.each(['--model', '--api-key-id', '--fee-type', '--production-step', '--other'])(
    'does not apply the service dictionary to %s error hints',
    (flag) => {
      const error = billingFilterValueError(flag, ['invalid'], {
        items: [{ code: 'sfm_inferenceHH_public_intl', name: 'Original dimension name' }],
      });
      expect(error).toMatchObject({ code: 'INVALID_ARGUMENT', exitCode: 4 });
      expect(error.hint).toContain('sfm_inferenceHH_public_intl');
      expect(error.hint).toContain('Original dimension name');
      expect(error.hint).not.toContain('Happy Series Model');
    },
  );

  it('still reports no available values for an empty service directory', () => {
    const error = billingFilterValueError('--service', ['invalid'], { items: [] });
    expect(error).toMatchObject({ code: 'INVALID_ARGUMENT', exitCode: 4 });
    expect(error.hint).toMatch(/no.*available|没有.*可用|暂无.*可用/i);
    expect(error.hint).not.toContain('Happy Series Model');
  });

  it('supports frozen raw options without rewriting data used by JSON output', () => {
    const available: BillingFilterOptions = {
      items: [
        { code: 'sfm_inferenceFunAudio_public_intl', name: 'FunAudio Models' },
        {
          code: 'sfm_tokenplanextrausage_public_intl',
          name: 'sfm_tokenplanextrausage_public_intl',
        },
        { code: 'sfm_tokenplanextrausage_public_cn', name: 'sfm_tokenplanextrausage_public_cn' },
      ],
    };
    const originalJson = JSON.stringify(available);
    for (const item of available.items) Object.freeze(item);
    Object.freeze(available.items);
    Object.freeze(available);
    expect(buildBillingFilterValuesViewModel(available, 'service').rows).toEqual([
      ['sfm_inferenceFunAudio_public_intl', 'Fun Speech Model'],
      ['sfm_tokenplanextrausage_public_intl', 'sfm_tokenplanextrausage_public_intl'],
      ['sfm_tokenplanextrausage_public_cn', 'sfm_tokenplanextrausage_public_cn'],
    ]);
    expect(billingFilterValueError('--service', ['invalid'], available).hint).toBe(
      [
        'Available values for --service:',
        '  "sfm_inferenceFunAudio_public_intl" ("Fun Speech Model")',
        '  "sfm_tokenplanextrausage_public_intl" ("sfm_tokenplanextrausage_public_intl")',
        '  "sfm_tokenplanextrausage_public_cn" ("sfm_tokenplanextrausage_public_cn")',
      ].join('\n'),
    );
    expect(JSON.stringify(available)).toBe(originalJson);
  });
});

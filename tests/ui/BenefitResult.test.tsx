import React from 'react';
import { render } from 'ink-testing-library';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderBenefitTable } from '../../src/ui/BenefitResult.js';
import { buildQuotaViewModel, buildSwitchViewModel } from '../../src/view-models/benefit/index.js';
import { quotaGroup, quotaResult, switchResult } from '../helpers/benefit-result-fixtures.js';

const output = vi.hoisted(() => ({ frames: [] as string[] }));
vi.mock('../../src/ui/render.js', () => ({
  renderWithInk: vi.fn(async (element: React.ReactElement) => {
    const ui = render(element);
    output.frames.push(ui.lastFrame() ?? '');
    ui.unmount();
  }),
}));

const originalColumns = process.stdout.columns;
const originalRows = process.stdout.rows;

describe('benefit static table rendering', () => {
  beforeEach(() => {
    output.frames = [];
    Object.defineProperty(process.stdout, 'columns', { configurable: true, value: 120 });
    Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 24 });
  });
  afterEach(() => {
    Object.defineProperty(process.stdout, 'columns', {
      configurable: true,
      value: originalColumns,
    });
    Object.defineProperty(process.stdout, 'rows', { configurable: true, value: originalRows });
  });

  it('renders a standard statistics table and omits empty detail headers', async () => {
    const data = switchResult({
      scope: 'all',
      items: [
        {
          modelCode: 'qwen-plus',
          templateCode: 'quota-plus-intl',
          from: 'off',
          to: 'off',
          result: 'unchanged',
          submitted: true,
          switchReason: null,
          error: null,
        },
      ],
    });
    await renderBenefitTable(buildSwitchViewModel(data));
    const text = output.frames.join('\n');
    expect(text).toMatch(
      /Updated\s+│\s+Unchanged\s+│\s+Skipped\s+│\s+Not changed\s+│\s+Failed\s+│\s+Not confirmed/,
    );
    expect(text).toContain('─');
    expect(text).not.toContain('From');
    expect(text).not.toContain('Reason');
  });

  it.each([
    { width: 120, height: 24 },
    { width: 40, height: 8 },
  ])(
    'renders model counts without internal differences at $width by $height',
    async ({ width, height }) => {
      Object.defineProperty(process.stdout, 'columns', { configurable: true, value: width });
      Object.defineProperty(process.stdout, 'rows', { configurable: true, value: height });
      const data = switchResult({
        scope: 'all',
        items: Array.from({ length: 508 }, (_, index) => ({
          modelCode: `model-${index}`,
          templateCode: `template-${index}`,
          from: 'off',
          to: 'off',
          result: 'unchanged',
          submitted: true,
          switchReason: null,
          error: null,
        })),
        counts: { success: 0, ignore: 516, failed: 0 },
        serverCounts: { success: 0, ignore: 516, failed: 0 },
      });
      const original = structuredClone(data);
      await renderBenefitTable(buildSwitchViewModel(data));
      const text = output.frames.join('\n');
      expect(text).toContain('508');
      expect(text).toContain('Unchanged');
      expect(text).not.toContain('516');
      expect(text).not.toContain('Model results cover');
      expect(text).not.toContain('Service processing counts differ');
      expect(text).not.toContain('use --format json');
      expect(text).not.toContain('Recheck:');
      expect(data).toEqual(original);
    },
  );

  it('renders narrow statistics by metric and preserves operation hints', async () => {
    Object.defineProperty(process.stdout, 'columns', { configurable: true, value: 40 });
    const data = switchResult({
      scope: 'all',
      resultCompleteness: 'incomplete',
      outcome: 'unverified',
      items: [],
    });
    await renderBenefitTable(buildSwitchViewModel(data));
    const text = output.frames.join('\n');
    expect(text).toContain('Metric');
    expect(text).toContain('Count');
    expect(text).toContain('Updated');
    expect(text).toContain('Not confirmed');
    expect(text).toContain('Recheck:');
    expect(text).not.toContain('From');
  });

  it('prints a short-terminal table once while retaining every requested row', async () => {
    Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 8 });
    const vm = buildQuotaViewModel(
      quotaResult({
        items: Array.from({ length: 20 }, (_, index) =>
          quotaGroup({ modelCode: `model-${index}` }),
        ),
      }),
    );
    await renderBenefitTable(vm, vm.rows, 'Page 1/1 (20 items)');
    const text = output.frames.join('\n');
    expect(text).toContain('model-0');
    expect(text).toContain('model-19');
    expect(text).toContain('Remaining');
    expect(text).toContain('Page 1/1 (20 items)');
    expect(output.frames).toHaveLength(1);
    expect(text.match(/Model Code/g)).toHaveLength(1);
  });

  it('uses narrow public fields without exposing instance identifiers', async () => {
    Object.defineProperty(process.stdout, 'columns', { configurable: true, value: 36 });
    Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 8 });
    await renderBenefitTable(buildQuotaViewModel(quotaResult()));
    const text = output.frames.join('\n');
    expect(text).toContain('Model Code: qwen-plus');
    expect(text).toContain('Total: 100 tokens');
    expect(text).toContain('Remaining: 20 tokens');
    expect(text).not.toContain('Remaining Rate');
    expect(text).not.toContain('trial-plus');
    expect(text).not.toContain('quota-plus-intl');
  });
});

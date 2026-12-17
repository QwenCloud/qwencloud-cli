import type { ComponentProps } from 'react';
import { render } from 'ink-testing-library';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BenefitTable } from '../../src/ui/BenefitTable.js';

const terminal = vi.hoisted(() => ({ size: { columns: 120, rows: 80 } }));
vi.mock('../../src/ui/useTerminalSize.js', async (original) => ({
  ...(await original<typeof import('../../src/ui/useTerminalSize.js')>()),
  useTerminalSize: () => terminal.size,
}));
type ViewModel = ComponentProps<typeof BenefitTable>['vm'];

function model(count = 25): ViewModel {
  return {
    title: 'Model Free Quotas',
    columns: [
      { key: 'model', header: 'Model' },
      { key: 'total', header: 'Total' },
      { key: 'used', header: 'Used' },
      { key: 'rate', header: 'Remaining Rate' },
      { key: 'expiry', header: 'Expire Date' },
      { key: 'status', header: 'Status' },
    ],
    rows: Array.from({ length: count }, (_, index) => ({
      model: `model-${index}`,
      total: '1M tokens',
      used: '123K tokens',
      rate: '87.7%',
      expiry: '2026-12-01',
      status: 'Active',
    })),
    details: [],
    footer: [],
  };
}

async function settle() {
  await new Promise<void>((resolve) => setImmediate(resolve));
  await new Promise<void>((resolve) => setImmediate(resolve));
}

describe('benefit standard interactive table', () => {
  beforeEach(() => {
    terminal.size = { columns: 120, rows: 80 };
  });
  afterEach(() => vi.restoreAllMocks());

  it('shows twenty groups per page and navigates through real arrow input', async () => {
    const ui = render(
      <BenefitTable vm={model()} page={1} pageSize={20} all={false} onInterrupt={() => {}} />,
    );
    try {
      await settle();
      expect(ui.lastFrame()).toContain('model-0');
      expect(ui.lastFrame()).toContain('model-19');
      expect(ui.lastFrame()).not.toContain('model-20');
      expect(ui.lastFrame()).toContain('Remaining Rate');
      ui.stdin.write('\u001b[C');
      await settle();
      expect(ui.lastFrame()).toContain('model-20');
      expect(ui.lastFrame()).not.toMatch(/\bmodel-0\b/);
      ui.stdin.write('\u001b[D');
      await settle();
      expect(ui.lastFrame()).toContain('model-0');
    } finally {
      ui.unmount();
    }
  });

  it('starts on the requested page without including the previous page', async () => {
    const ui = render(
      <BenefitTable vm={model()} page={2} pageSize={20} all={false} onInterrupt={() => {}} />,
    );
    try {
      await settle();
      expect(ui.lastFrame()).toContain('model-20');
      expect(ui.lastFrame()).toContain('model-24');
      expect(ui.lastFrame()).not.toMatch(/\bmodel-0\b/);
    } finally {
      ui.unmount();
    }
  });

  it('uses public field labels in a narrow window without internal instance details', async () => {
    terminal.size = { columns: 36, rows: 30 };
    const vm = model(1);
    vm.details = [['trial-current', 'trial-older']];
    const ui = render(
      <BenefitTable vm={vm} page={1} pageSize={20} all={false} onInterrupt={() => {}} />,
    );
    try {
      await settle();
      expect(ui.lastFrame()).toContain('Model: model-0');
      expect(ui.lastFrame()).toContain('Total: 1M tokens');
      expect(ui.lastFrame()).toContain('Used: 123K tokens');
      expect(ui.lastFrame()).toContain('Remaining Rate: 87.7%');
      expect(ui.lastFrame()).not.toContain('trial-current');
      expect(ui.lastFrame()).not.toContain('trial-older');
    } finally {
      ui.unmount();
    }
  });

  it('clamps a deep narrow scroll when resized wide so the first up key moves', async () => {
    terminal.size = { columns: 36, rows: 18 };
    const vm = model();
    const element = () => (
      <BenefitTable vm={vm} page={1} pageSize={20} all={false} onInterrupt={() => {}} />
    );
    const ui = render(element());
    try {
      await settle();
      for (let index = 0; index < 60; index++) {
        ui.stdin.write('\u001b[B');
        await settle();
      }
      terminal.size = { columns: 120, rows: 18 };
      ui.rerender(element());
      await settle();
      const wide = ui.lastFrame();
      expect(wide).toContain('Remaining Rate');
      ui.stdin.write('\u001b[A');
      await settle();
      expect(ui.lastFrame()).not.toBe(wide);
      ui.stdin.write('\u001b[C');
      await settle();
      expect(ui.lastFrame()).toContain('model-20');
    } finally {
      ui.unmount();
    }
  });

  it('requests static output once when fixed summary content cannot fit the terminal', async () => {
    terminal.size = { columns: 40, rows: 8 };
    const vm = model(1);
    vm.summary = {
      columns: [{ key: 'updated', header: 'Updated' }],
      rows: [{ updated: '1' }],
      narrow: {
        columns: [
          { key: 'metric', header: 'Metric' },
          { key: 'count', header: 'Count' },
        ],
        rows: [{ metric: 'Updated', count: '1' }],
      },
    };
    const onStaticFallback = vi.fn();
    const ui = render(
      <BenefitTable
        vm={vm}
        page={1}
        pageSize={20}
        all={false}
        onInterrupt={() => {}}
        onStaticFallback={onStaticFallback}
      />,
    );
    try {
      await settle();
      expect(onStaticFallback).toHaveBeenCalledTimes(1);
      await settle();
      expect(onStaticFallback).toHaveBeenCalledTimes(1);
    } finally {
      ui.unmount();
    }
  });

  it('calls the interrupt handler and stops handling input after Ctrl+C', async () => {
    const onInterrupt = vi.fn();
    const ui = render(
      <BenefitTable vm={model(1)} page={1} pageSize={20} all={false} onInterrupt={onInterrupt} />,
    );
    try {
      await settle();
      ui.stdin.write('\u0003');
      await settle();
      expect(onInterrupt).toHaveBeenCalledTimes(1);
      ui.stdin.write('\u0003');
      await settle();
      expect(onInterrupt).toHaveBeenCalledTimes(1);
    } finally {
      ui.unmount();
    }
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { stripVTControlCharacters } from 'node:util';
import { renderTokenPlanListInk } from '../../src/ui/TokenPlanList.js';
import { buildTokenPlanListViewModel } from '../../src/view-models/subscription/tokenplan-list.js';

afterEach(() => vi.restoreAllMocks());

describe('Token Plan catalog output', () => {
  it.each([40, 120])('prints a full catalog in a TTY at %s columns', async (columns) => {
    const descriptors = new Map(
      ['columns', 'rows', 'isTTY'].map((key) => [
        key,
        Object.getOwnPropertyDescriptor(process.stdout, key),
      ]),
    );
    const stdinDescriptor = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
    Object.defineProperties(process.stdout, {
      columns: { value: columns, configurable: true },
      rows: { value: 12, configurable: true },
      isTTY: { value: true, configurable: true },
    });
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    const writeSpy = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation(((_chunk: unknown) => true) as typeof process.stdout.write);
    try {
      const vm = buildTokenPlanListViewModel({
        authenticated: false,
        edition: 'individual',
        billingCycle: 'monthly',
        completeness: 'complete',
        sections: [
          {
            edition: 'individual',
            billingCycleSupported: true,
            subscriptionStatus: 'not_subscribed',
            currentPlan: null,
            currentBillingCycle: null,
            subscriptionUrl: null,
            diagnostics: [],
            rows: Array.from({ length: 25 }, (_, index) => ({
              type: 'Individual',
              specCode: `mock-static-tier-${index}`,
              seatType: null,
              name: `Static Tier ${index}`,
              price: '10',
              currency: 'USD',
              inventory: true,
              weeklyCredits: 100,
              monthlyCredits: 100,
              status: 'purchasable' as const,
            })),
          },
        ],
      });
      await renderTokenPlanListInk(vm);
      const raw = writeSpy.mock.calls.map((call) => String(call[0])).join('');
      const output = stripVTControlCharacters(raw);
      expect(output).toContain('TOKEN PLAN CATALOG');
      expect(output.match(/mock-static-tier-\d+/g)).toHaveLength(25);
      expect(output).toContain('mock-static-tier-0');
      expect(output).toContain('mock-static-tier-24');
      expect(output).toContain(`\n${vm.note}\n`);
      for (const sequence of ['[2J', '[3J', '[?1049h', '[?1049l'])
        expect(raw).not.toContain(String.fromCharCode(27) + sequence);
    } finally {
      for (const [key, descriptor] of descriptors) {
        if (descriptor) Object.defineProperty(process.stdout, key, descriptor);
        else Reflect.deleteProperty(process.stdout, key);
      }
      if (stdinDescriptor) Object.defineProperty(process.stdin, 'isTTY', stdinDescriptor);
      else Reflect.deleteProperty(process.stdin, 'isTTY');
    }
  });

  it.each([40, 120])(
    'prints copyable commands with one blank row at %s columns',
    async (columns) => {
      const descriptors = new Map(
        ['columns', 'rows', 'isTTY'].map((key) => [
          key,
          Object.getOwnPropertyDescriptor(process.stdout, key),
        ]),
      );
      Object.defineProperties(process.stdout, {
        columns: { value: columns, configurable: true },
        rows: { value: 12, configurable: true },
        isTTY: { value: true, configurable: true },
      });
      const writeSpy = vi
        .spyOn(process.stdout, 'write')
        .mockImplementation(((_chunk: unknown) => true) as typeof process.stdout.write);
      try {
        const vm = buildTokenPlanListViewModel({
          authenticated: false,
          edition: 'individual',
          billingCycle: 'monthly',
          completeness: 'complete',
          sections: [],
        });
        await renderTokenPlanListInk(vm);
        const output = stripVTControlCharacters(
          writeSpy.mock.calls.map((call) => String(call[0])).join(''),
        );
        expect(output).toContain('TOKEN PLAN CATALOG');
        expect(output).toContain(
          'BILLING CYCLE monthly\n\nNote: Times: UTC (UTC+0).\n\n' + vm.note + '\n',
        );
        expect(output).toContain(
          '\n  qwencloud subscription tokenplan list --edition individual --billing-cycle quarterly\n',
        );
        expect(output).toContain('\n  qwencloud auth login\n');
        expect(output.match(/To view another billing cycle, run:/g)).toHaveLength(1);
        expect(output).not.toContain('subscription tokenplan purchase');
        const raw = writeSpy.mock.calls.map((call) => String(call[0])).join('');
        for (const sequence of ['[2J', '[3J', '[?1049h'])
          expect(raw).not.toContain(String.fromCharCode(27) + sequence);
      } finally {
        for (const [key, descriptor] of descriptors) {
          if (descriptor) Object.defineProperty(process.stdout, key, descriptor);
          else Reflect.deleteProperty(process.stdout, key);
        }
      }
    },
  );
});

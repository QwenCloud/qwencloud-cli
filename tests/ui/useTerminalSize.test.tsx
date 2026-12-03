import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { render } from 'ink-testing-library';
import { Text } from 'ink';
import { useTerminalSize } from '../../src/ui/useTerminalSize.js';

function TerminalSizeProbe() {
  const size = useTerminalSize();
  return (
    <Text>
      {size.columns}x{size.rows}
    </Text>
  );
}

describe('terminal size test lifecycle', () => {
  let baseline: number;
  beforeAll(() => {
    baseline = process.stdout.listenerCount('resize');
  });
  beforeEach(() => {
    expect(process.stdout.listenerCount('resize')).toBe(baseline);
  });
  afterAll(() => {
    expect(process.stdout.listenerCount('resize')).toBe(baseline);
  });

  it.each(Array.from({ length: 35 }, (_, i) => i))('cleans up rendered instance %i', async () => {
    const view = render(<TerminalSizeProbe />);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(view.lastFrame()).toMatch(/\d+x\d+/);
    expect(process.stdout.listenerCount('resize')).toBe(baseline + 1);
  });
});

import { it, expect } from 'vitest';
import chalk from 'chalk';
import { consumptionTableLines } from '../../src/ui/usage-consumption-layout.js';
import { stripAnsi, visibleWidth } from '../../src/ui/textWrap.js';
import { theme } from '../../src/ui/theme.js';
it('preserves protected request ids, duration headers, and all metric lines through width changes', () => {
  const columns = [
    { key: 'requestId', header: 'Request ID' },
    { key: 'time', header: 'Time' },
    { key: 'latency', header: 'Latency' },
    { key: 'ttft', header: 'TTFT' },
    { key: 'usage', header: 'Usage' },
  ];
  const row = {
    requestId: 'req-full-123456789012345678901234567890',
    time: '2026-11-23T12:00:00+08:00',
    latency: '0.05s',
    ttft: '0.00s',
    usage: 'Input tokens: 9007199254740993\nOutput tokens: 5',
  };
  const narrow = stripAnsi(consumptionTableLines(columns, [row], 40).join('\n'));
  expect(narrow.replace(/\s/g, '')).toContain('RequestID:' + row.requestId);
  expect(consumptionTableLines(columns, [row], 40).every((line) => visibleWidth(line) <= 40)).toBe(
    true,
  );
  expect(narrow).toContain('Latency: 0.05s');
  expect(narrow).toContain('TTFT: 0.00s');
  expect(narrow).toContain('9007199254740993');
  const wide = consumptionTableLines(columns, [row], 180);
  expect(wide.join('\n')).toContain(row.requestId);
  expect(stripAnsi(wide.join('\n'))).toContain('Input tokens: 9007199254740993');
  expect(wide.every((line) => visibleWidth(line) <= 180)).toBe(true);
  expect(stripAnsi(wide.join('\n'))).not.toContain('Expand the terminal');
});

it('preserves five token metrics, distinct units and the full Total through wide, narrow and restored layouts', () => {
  const columns = [
    { key: 'model', header: 'Model' },
    { key: 'usage', header: 'Usage' },
  ];
  const metrics = [
    'Total tokens: 9007199254740993 tokens',
    'Input tokens: 9007199254740983 tokens',
    'Uncached input tokens: 9007199254740903 tokens',
    'Cached tokens: 80.00 tokens',
    'Output tokens: 10.000 tokens',
    'Input tokens: 123.4500 characters',
  ];
  const rows = [
    { model: 'qwen-plus', usage: metrics.join('\n') },
    { model: 'Total', usage: 'Tokens: 18014398509481986 tokens' },
  ];
  const firstWide = consumptionTableLines(columns, rows, 300);
  const narrow = consumptionTableLines(columns, rows, 20);
  const restoredWide = consumptionTableLines(columns, rows, 300);
  for (const lines of [firstWide, narrow, restoredWide]) {
    const output = stripAnsi(lines.join('\n'));
    for (const metric of metrics)
      expect(output.replace(/\s/g, '')).toContain(metric.replace(/\s/g, ''));
    expect(output).toContain('18014398509481986');
    expect(output).toContain('Total');
    expect(output).not.toContain('…');
  }
  expect(stripAnsi(narrow.join('\n'))).toContain('Model: qwen-plus');
  expect(narrow.every((line) => visibleWidth(line) <= 20)).toBe(true);
  expect(restoredWide).toEqual(firstWide);
  expect(firstWide.every((line) => visibleWidth(line) <= 300)).toBe(true);
});

it('keeps the existing background, foreground and bold theme on a wide table header', () => {
  const priorLevel = chalk.level;
  try {
    chalk.level = 3;
    const lines = consumptionTableLines(
      [
        { key: 'model', header: 'Model' },
        { key: 'usage', header: 'Usage' },
      ],
      [{ model: 'qwen-plus', usage: 'Total tokens: 9007199254740993' }],
      180,
    );
    const header = lines.find(
      (line) => stripAnsi(line).includes('Model') && stripAnsi(line).includes('Usage'),
    );
    const marker = 'HEADER_STYLE_MARKER';
    expect(header).toBeDefined();
    expect(header).toContain(chalk.bgHex(theme.tableHeader.bg)(marker).split(marker)[0]);
    expect(header).toContain(chalk.hex(theme.tableHeader.fg)(marker).split(marker)[0]);
    expect(header).toContain(String.fromCharCode(27) + '[1m');
  } finally {
    chalk.level = priorLevel;
  }
});

it.each([
  { value: '-12345678901234567890.123456789', width: 40 },
  { value: '+12345678901234567890', width: 30 },
  { value: '1.234567890123456789e+20', width: 35 },
  { value: '-1.234567890123456789e-20', width: 35 },
])('protects the complete signed or exponent value $value at width $width', ({ value, width }) => {
  const columns = [
    { key: 'model', header: 'Model' },
    { key: 'usage', header: 'Usage' },
  ];
  const rows = [{ model: 'qwen-plus', usage: `Tokens: ${value} tokens` }];
  const firstWide = consumptionTableLines(columns, rows, 160);
  const narrow = consumptionTableLines(columns, rows, width);
  const restoredWide = consumptionTableLines(columns, rows, 160);
  for (const lines of [firstWide, narrow, restoredWide]) {
    const output = stripAnsi(lines.join('\n'));
    expect(output).toContain(value);
    expect(output).not.toContain('…');
  }
  expect(restoredWide).toEqual(firstWide);
});

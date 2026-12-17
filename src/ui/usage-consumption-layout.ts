import type { Column } from './Table.js';
import chalk from 'chalk';
import { visibleWidth, padEndVisible, truncateByDisplayWidth, wrapText } from './textWrap.js';
import { theme } from './theme.js';

export type UsageTableColumn = Column & { wrap?: boolean; labelOnOwnLine?: boolean };

/** Preserve complete cells and headers; expand to field rows when protected columns cannot fit. */
export function consumptionTableLayout(
  columns: UsageTableColumn[],
  rows: Record<string, string>[],
  width: number,
  options: {
    styled?: boolean;
    itemOffset?: number;
    detailColumns?: UsageTableColumn[];
    items?: { columns: UsageTableColumn[]; rows: Record<string, string>[]; force?: boolean };
  } = {},
): { header: string[]; body: string[]; narrow: boolean } {
  const widths = columns.map((column) =>
    Math.max(
      visibleWidth(column.header),
      ...rows.flatMap((row) => (row[column.key] ?? '').split('\n').map(visibleWidth)),
    ),
  );
  const minimum = columns.map((column, index) => {
    if (column.wrap === false) return widths[index];
    if (column.wrap === true) return visibleWidth(column.header);
    if (column.key === 'usage')
      return Math.max(
        visibleWidth(column.header),
        ...rows
          .flatMap(
            (row) =>
              (row.usage ?? '').match(/[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/g) ?? [],
          )
          .map(visibleWidth),
      );
    return ['model', 'errorCode'].includes(column.key)
      ? visibleWidth(column.header)
      : widths[index];
  });
  const fullWidth = () => widths.reduce((sum, value) => sum + value, 0) + (columns.length - 1) * 3;
  while (fullWidth() > width) {
    const candidates = widths
      .map((value, index) => ({ value, index }))
      .filter(({ value, index }) => value > minimum[index])
      .sort((a, b) => b.value - a.value);
    if (!candidates.length) break;
    widths[candidates[0].index]--;
  }
  const styled = options.styled ?? true;
  if (options.items?.force || fullWidth() > width)
    return {
      narrow: true,
      header: [],
      body: (options.items?.rows ?? rows).flatMap((row, index) => [
        ...(index ? [''] : []),
        ...wrapText('Item ' + ((options.itemOffset ?? 0) + index + 1), width),
        ...(options.items?.columns ?? options.detailColumns ?? columns).flatMap((column) => {
          const cell = row[column.key] ?? '-';
          const label = column.header + ':';
          const value = label + (column.labelOnOwnLine ? '\n' : ' ') + cell;
          if (column.wrap === false)
            return visibleWidth(value) <= width
              ? [value]
              : [...wrapText(label, width), truncateByDisplayWidth(cell, width)];
          const lines = wrapText(value, width);
          // Keep a status cell's colour after width wrapping removes control sequences.
          // eslint-disable-next-line no-control-regex -- terminal style sequences
          const color = styled ? value.match(/\x1b\[[0-9;]*m/)?.[0] : undefined;
          return color
            ? lines.map((line) => color + line + String.fromCharCode(27) + '[0m')
            : lines;
        }),
      ]),
    };
  const header = columns
    .map((column, index) => padEndVisible(column.header, widths[index]))
    .join(' │ ');
  const separator = widths.map((size) => '─'.repeat(size)).join('─┼─');
  const headerLines = [
    styled ? chalk.bgHex(theme.tableHeader.bg).hex(theme.tableHeader.fg).bold(header) : header,
    styled ? theme.border(separator) : separator,
  ];
  const body: string[] = [];
  for (const row of rows) {
    const cells = columns.map((column, index) =>
      (row[column.key] ?? '')
        .split('\n')
        .flatMap((line) =>
          visibleWidth(line) <= widths[index] ? [line] : wrapText(line, Math.max(1, widths[index])),
        ),
    );
    const height = Math.max(1, ...cells.map((lines) => lines.length));
    for (let index = 0; index < height; index++)
      body.push(
        cells
          .map((lines, column) => padEndVisible(lines[index] ?? '', widths[column]))
          .join(styled ? theme.border(' │ ') : ' │ '),
      );
  }
  return { header: headerLines, body, narrow: false };
}

export function consumptionTableLines(
  columns: Column[],
  rows: Record<string, string>[],
  width: number,
  context: string[] = [],
): string[] {
  const layout = consumptionTableLayout(columns, rows, width);
  return [
    ...context.flatMap((line) => wrapText(line, width)),
    ...(layout.narrow ? [...wrapText('Expand the terminal to display the table.', width), ''] : []),
    ...layout.header,
    ...layout.body,
  ];
}

import chalk from 'chalk';
import type { TableData, TableLineLayout } from './tableLayout.js';
import { theme } from './theme.js';
import { visibleWidth, wrapText } from './textWrap.js';

// Use the full-width detail layout when the setting transitions and results do not fit.
const wrapKeys = new Set(['canSwitch', 'diagnosis', 'orderTypes', 'metric']);

export function benefitNoteLines(notes: readonly string[]): string[] {
  if (notes.length === 1) return [`Note: ${notes[0]}`];
  return notes.length ? ['Notes:', ...notes.map((note, index) => `${index + 1}. ${note}`)] : [];
}

export const benefitHeightNote =
  'The terminal is too short for interactive paging. The current page is shown in full. Increase the terminal height and rerun the command.';
export const benefitChangeHeightNote =
  'The terminal is too short for interactive paging. The full operation result is shown.';

export function benefitPageLabel(page: number, totalPages: number, total: number): string {
  return `Page ${page}/${totalPages} (${total} items)`;
}

export function benefitDetailLayout(
  { columns, rows }: TableData,
  width: number,
  offset = 0,
): TableLineLayout | undefined {
  if (!rows.length) return undefined;
  const minimums = columns.map(({ header }) => visibleWidth(header));
  const widths = columns.map(({ key }, index) =>
    rows.reduce((max, row) => Math.max(max, visibleWidth(row[key] ?? '')), minimums[index]),
  );
  let excess = widths.reduce((sum, value) => sum + value, 0) + (columns.length - 1) * 3 + 1 - width;
  const multiline = rows.some((row) => columns.some(({ key }) => row[key]?.includes('\n')));
  if (excess <= 0 && !multiline) return undefined;
  while (excess > 0) {
    const target = columns.reduce(
      (best, column, index) =>
        wrapKeys.has(column.key) &&
        widths[index] > minimums[index] &&
        (best < 0 || widths[index] > widths[best])
          ? index
          : best,
      -1,
    );
    if (target < 0)
      return {
        header: [],
        lines: rows.flatMap((row, index) => [
          ...(index ? [''] : []),
          ...wrapText(`Item ${offset + index + 1}`, width),
          ...columns.flatMap(({ header, key }) => wrapText(`${header}: ${row[key] ?? ''}`, width)),
        ]),
      };
    widths[target]--;
    excess--;
  }
  const line = (cells: string[], divider: string) =>
    cells
      .map((cell, index) => {
        const padding = ' '.repeat(Math.max(0, widths[index] - visibleWidth(cell)));
        return columns[index].align === 'right' ? padding + cell : cell + padding;
      })
      .join(divider);
  return {
    header: [
      chalk
        .bgHex(theme.tableHeader.bg)
        .hex(theme.tableHeader.fg)
        .bold(
          `${line(
            columns.map(({ header }) => header),
            ' │ ',
          )} `,
        ),
      theme.border(widths.map((value) => '─'.repeat(value)).join('─┼─')),
    ],
    lines: rows.flatMap((row) => {
      const cells = columns.map(({ key }, index) => wrapText(row[key] ?? '', widths[index]));
      return Array.from({ length: Math.max(...cells.map((cell) => cell.length)) }, (_, index) =>
        line(
          cells.map((cell) => cell[index] ?? ''),
          theme.border(' │ '),
        ),
      );
    }),
  };
}

export function benefitDetailLines(
  data: TableData,
  width: number,
  offset = 0,
): string[] | undefined {
  const layout = benefitDetailLayout(data, width, offset);
  return layout && [...layout.header, ...layout.lines];
}

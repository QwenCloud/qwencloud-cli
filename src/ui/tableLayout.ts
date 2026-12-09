import type { Column } from './Table.js';
import { visibleWidth } from './textWrap.js';

export interface TableData {
  columns: Column[];
  rows: Record<string, string>[];
}

export interface TableLineLayout {
  header: string[];
  lines: string[];
}

export function tableDisplayWidth(table: TableData): number {
  return table.columns.reduce(
    (sum, column) =>
      sum +
      Math.max(
        visibleWidth(column.header),
        ...table.rows.map((row) => visibleWidth(row[column.key] ?? '')),
      ),
    Math.max(0, table.columns.length - 1) * 3 + 1,
  );
}

export function selectTableLayout(
  table: TableData & { narrow?: TableData },
  width: number,
): TableData {
  return tableDisplayWidth(table) > width ? (table.narrow ?? table) : table;
}

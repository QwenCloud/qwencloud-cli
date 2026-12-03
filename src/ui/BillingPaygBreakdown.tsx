import type { Column } from './Table.js';
import { visibleWidth } from './textWrap.js';
import React from 'react';
import type { BillingPaygBreakdownViewModel } from '../view-models/billing/payg-breakdown.js';
import { CommercialOutput } from './CommercialDisplay.js';
import { billingPaygSpec } from './billingCommercial.js';
import { renderWithInk } from './render.js';
import { renderPaginatedTable } from './paginated-table.js';
import { commercialHeading, commercialTableLayout } from './commercialOutput.js';

export function buildBillingPaygRows(vm: BillingPaygBreakdownViewModel): Record<string, string>[] {
  return vm.rows.map((row) =>
    Object.fromEntries(row.map((value, index) => [String(index), value])),
  );
}

export function billingPaygPageLines(
  columns: Column[],
  rows: Record<string, string>[],
  width: number,
): string[] | undefined {
  const needed = columns.reduce(
    (sum, column) =>
      sum +
      Math.max(
        visibleWidth(column.header),
        ...rows.map((row) => visibleWidth(row[column.key] ?? '')),
      ),
    (columns.length - 1) * 3 + 1,
  );
  if (width >= needed) return undefined;
  return commercialTableLayout(
    columns.map((column) => column.header),
    rows.map((row) => columns.map((column) => row[column.key] ?? '—')),
    width,
    { styled: true },
  ).lines;
}

export function BillingPaygBreakdown({
  vm,
  width,
}: {
  vm: BillingPaygBreakdownViewModel;
  width?: number;
}) {
  return <CommercialOutput spec={billingPaygSpec(vm)} width={width} />;
}

export async function renderBillingPaygBreakdown(
  vm: BillingPaygBreakdownViewModel,
  navigation?: {
    loadPage: (page: number) => Promise<BillingPaygBreakdownViewModel>;
    signal: AbortSignal;
    onInterrupt: () => void;
  },
): Promise<void> {
  const tablePage = (value: BillingPaygBreakdownViewModel) => {
    const spec = billingPaygSpec(value);
    return {
      rows: spec.rows,
      before: [spec.metadata!.join('    '), ...(spec.before ?? [])],
      after: spec.after,
      notes: spec.notes,
      emptyMessage: spec.emptyMessage,
      renderLines: spec.bodyTitle
        ? (width: number) => [
            ...commercialHeading(spec.bodyTitle!, width, '-', true),
            ...commercialTableLayout(spec.headers, spec.rows, width, {
              minWidths: spec.minWidths,
              itemOffset: spec.itemOffset,
              styled: true,
            }).lines,
            ...(!spec.rows.length ? [spec.emptyMessage!] : []),
          ]
        : undefined,
    };
  };
  if (
    navigation &&
    (await renderPaginatedTable({
      title: vm.title,
      titleDivider: billingPaygSpec(vm).titleDivider,
      headers: vm.headers,
      total: vm.data.pagination.totalCount,
      pageSize: vm.data.pagination.pageSize,
      page: vm.data.pagination.page,
      hasMore: vm.data.pagination.hasMore,
      summaryFooter: true,
      minWidths: billingPaygSpec(vm).minWidths,
      initial: tablePage(vm),
      loadPage: async (page) => tablePage(await navigation.loadPage(page)),
      signal: navigation.signal,
      onInterrupt: navigation.onInterrupt,
    }))
  )
    return;
  await renderWithInk(<BillingPaygBreakdown vm={vm} />);
}

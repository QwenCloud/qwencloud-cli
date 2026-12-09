import React from 'react';
import type { BenefitViewModel } from '../view-models/benefit/index.js';
import { InteractiveTable } from './InteractiveTable.js';
import { benefitDetailLayout, benefitNoteLines } from './benefitLayout.js';

export interface BenefitTableProps {
  vm: BenefitViewModel;
  page: number;
  pageSize: number;
  all: boolean;
  onInterrupt: () => void;
  onStaticFallback?: (page: number) => void;
}
export function BenefitTable({
  vm,
  page,
  pageSize,
  all,
  onInterrupt,
  onStaticFallback,
}: BenefitTableProps) {
  const perPage = all ? Math.max(1, vm.rows.length) : pageSize;
  const loadPage = async (number: number) =>
    vm.rows.slice((number - 1) * perPage, number * perPage);
  return (
    <InteractiveTable
      columns={vm.columns}
      totalItems={vm.rows.length}
      perPage={perPage}
      initialPage={page}
      initialRows={vm.rows.slice((page - 1) * perPage, page * perPage)}
      loadPage={loadPage}
      title={vm.title}
      summary={vm.summary}
      summaryLayout={benefitDetailLayout}
      note={benefitNoteLines(vm.footer)}
      pageLines={(rows, width, number = page) =>
        benefitDetailLayout({ columns: vm.columns, rows }, width, (number - 1) * perPage)
      }
      fixedFooter
      onInterrupt={onInterrupt}
      onStaticFallback={onStaticFallback}
    />
  );
}

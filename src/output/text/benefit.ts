import type { BenefitViewModel } from '../../view-models/benefit/index.js';
import { benefitPageLines } from '../../view-models/benefit/index.js';
import { selectTableLayout } from '../../ui/tableLayout.js';
import { benefitNoteLines } from '../../ui/benefitLayout.js';
import { stripAnsi } from '../../ui/textWrap.js';

export function renderBenefitText(
  vm: BenefitViewModel,
  rows = vm.rows,
  pageFooter?: string,
): string {
  const width = process.stdout.columns ?? 80;
  const summary = vm.summary ? selectTableLayout(vm.summary, width) : undefined;
  return stripAnsi(
    [
      vm.title,
      ...(rows.length ? ['', ...benefitPageLines({ ...vm, rows }, 0, rows.length, width)] : []),
      ...(pageFooter ? ['', pageFooter] : []),
      ...(summary
        ? ['', ...benefitPageLines({ ...vm, ...summary }, 0, summary.rows.length, width)]
        : []),
      ...(vm.footer.length ? ['', ...benefitNoteLines(vm.footer)] : []),
    ].join('\n'),
  );
}

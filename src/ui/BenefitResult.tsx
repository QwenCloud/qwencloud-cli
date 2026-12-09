import React from 'react';
import { Box, Text } from 'ink';
import type { BenefitViewModel } from '../view-models/benefit/index.js';
import { benefitDetailLines, benefitNoteLines } from './benefitLayout.js';
import { Section } from './Section.js';
import { Table } from './Table.js';
import { renderWithInk } from './render.js';
import { selectTableLayout, type TableData } from './tableLayout.js';
import { visibleWidth, wrapText } from './textWrap.js';
import { colors } from './theme.js';

export async function renderBenefitTable(
  vm: BenefitViewModel,
  rows = vm.rows,
  footer?: string,
  offset = 0,
): Promise<void> {
  const width = process.stdout.columns ?? 80;
  const innerWidth = Math.max(1, width - 2);
  const lines = (values: string[], color?: string) => (
    <Box flexDirection="column" paddingLeft={2}>
      {values.map((line, index) => (
        <Text key={index} color={color} wrap="truncate-end">
          {line || ' '}
        </Text>
      ))}
    </Box>
  );
  const table = (data: TableData, itemOffset = 0) => {
    const detail = benefitDetailLines(data, innerWidth, itemOffset);
    return detail ? (
      lines(detail)
    ) : (
      <Table columns={data.columns} data={data.rows} truncate maxTotalWidth={width} />
    );
  };
  const notes = benefitNoteLines(vm.footer).flatMap((note) => wrapText(note, innerWidth));
  await renderWithInk(
    <Box flexDirection="column" width={width}>
      {visibleWidth(vm.title) >= innerWidth ? (
        lines(wrapText(vm.title, innerWidth), colors.brand)
      ) : (
        <Section title={vm.title} maxWidth={width}>
          <Box />
        </Section>
      )}
      {rows.length > 0 && table({ columns: vm.columns, rows }, offset)}
      {footer && lines(wrapText(footer, innerWidth), colors.muted)}
      {vm.summary && table(selectTableLayout(vm.summary, innerWidth))}
      {notes.length > 0 && lines(notes, colors.warning)}
    </Box>,
  );
}

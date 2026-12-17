// Share Usage output layout and paging between static and interactive terminals.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Box, Text, useApp, useInput } from 'ink';
import type { Column } from './Table.js';
import { renderInteractive, renderWithInk } from './render.js';
import { hasInteractiveTableHeight, useTerminalSize } from './useTerminalSize.js';
import { consumptionTableLayout, type UsageTableColumn } from './usage-consumption-layout.js';
import { stripAnsi, visibleWidth, wrapText } from './textWrap.js';
import { theme } from './theme.js';
import { usagePageError } from '../utils/usage-errors.js';

type UsageTableLine = string | { heading: string };
type UsageTableData = { columns: Column[]; rows: Record<string, string>[] };

export interface UsageTablePage {
  rows: Record<string, string>[];
  wideTable?: { columns: UsageTableColumn[]; rows: Record<string, string>[] };
  metadata: UsageTableLine[];
  totals?: UsageTableLine[];
  totalsTable?: UsageTableData & { items?: UsageTableData };
  notes?: string[];
  totalItems?: number;
  totalCountUnavailable?: true;
  hasMore?: boolean;
  /** An incomplete server page can be read again without discarding the displayed rows. */
  retryable?: boolean;
}

export interface UsageTableOptions {
  title: string;
  titleRule?: '=';
  compact?: boolean;
  staticOutput?: boolean;
  columns: UsageTableColumn[];
  detailColumns?: UsageTableColumn[];
  totalItems: number;
  perPage: number;
  initialPage?: number;
  initial: UsageTablePage;
  /** Full collected series for text; server-paged lists keep their requested page. */
  textPage?: UsageTablePage;
  collectionComplete: boolean;
  /**
   * Load a one-based page. Once the signal is aborted, the result must not
   * change shared totals or the command's final status, even if the read finishes.
   */
  loadPage: (page: number, signal?: AbortSignal) => Promise<UsageTablePage>;
  /**
   * Refresh shared context without fetching a cached page again.
   * @param data Previously rendered page, including its rows and page-local metadata.
   * @param page One-based page number.
   * @returns The page projected with the latest shared query context.
   */
  refreshPage?: (data: UsageTablePage, page: number) => UsageTablePage;
  onInterrupt?: () => void;
}

const NARROW_NOTE = 'Widen the terminal and rerun the command to view this section as a table.';
const HEIGHT_NOTE =
  'The terminal is too short for interactive paging. The current page is shown in full. Increase the terminal height and rerun the command.';

function wrapped(values: readonly string[], width: number): string[] {
  return values.flatMap((line) =>
    line.split('\n').flatMap((part) => {
      if (visibleWidth(part) <= width) return [part];
      // A whole-line style, such as a total label, must survive wrapping.
      // eslint-disable-next-line no-control-regex -- terminal style sequences
      const style = part.match(/^(?:\x1b\[[0-9;]*m)+/)?.[0];
      return wrapText(part, width).map((value) =>
        style ? style + value + String.fromCharCode(27) + '[0m' : value,
      );
    }),
  );
}

function pageSummary(options: UsageTableOptions, data: UsageTablePage, page: number): string {
  if (data.totalCountUnavailable)
    return `Page ${page} | Page size ${options.perPage} | Showing ${data.rows.length} | Total: unknown`;
  const total = data.totalItems ?? options.totalItems;
  const pages = Math.max(1, Math.ceil(total / options.perPage));
  const more = data.hasMore ?? page * options.perPage < total;
  return `Page ${page}/${pages} | Page size ${options.perPage} | Showing ${data.rows.length} of ${total} | Has more: ${more ? 'yes' : 'no'}`;
}

function summaryLines(summary: string, width: number): string[] {
  return wrapped(visibleWidth(summary) <= width ? [summary] : summary.split(' | '), width);
}

function noteLines(notes: readonly string[], width: number, styled = false): string[] {
  const values = [...new Set(notes.filter(Boolean).map((note) => note.replace(/^Note: /, '')))];
  if (!values.length) return [];
  const title = values.length === 1 ? 'Note:' : 'Notes:';
  const label = styled ? theme.bold(title) : title;
  if (values.length === 1) return ['', ...wrapped([label + ' ' + values[0]], width)];
  return [
    '',
    label,
    ...values.flatMap((note) =>
      wrapText(note, Math.max(1, width - 2)).map(
        (line, index) => (index === 0 ? '- ' : '  ') + line,
      ),
    ),
  ];
}

function heading(title: string, width: number, styled: boolean, rule?: '=' | '─'): string[] {
  return wrapText(title, width).map((line, index, lines) => {
    const label = styled ? (rule === '─' ? theme.bold(line) : theme.brand.bold(line)) : line;
    if (rule && index < lines.length - 1) return label;
    const remaining = Math.max(0, width - visibleWidth(line));
    const gap = rule && remaining > 1 ? ' ' : '';
    const divider = gap + (rule ?? '─').repeat(remaining - gap.length);
    return label + (styled ? theme.border(divider) : divider);
  });
}

function sectionLines(lines: UsageTableLine[], width: number, styled: boolean): string[] {
  return lines.flatMap((line) =>
    typeof line === 'string' ? wrapped([line], width) : heading(line.heading, width, styled, '─'),
  );
}

function layout(
  options: UsageTableOptions,
  data: UsageTablePage,
  page: number,
  width: number,
  styled: boolean,
) {
  const wide = data.wideTable;
  const wideLayout = wide && consumptionTableLayout(wide.columns, wide.rows, width, { styled });
  const table =
    wideLayout && !wideLayout.narrow
      ? wideLayout
      : consumptionTableLayout(options.columns, data.rows, width, {
          styled,
          itemOffset: (page - 1) * options.perPage,
          detailColumns: options.detailColumns,
        });
  const totals = data.totalsTable;
  const totalsTable = totals
    ? consumptionTableLayout(totals.columns, totals.rows, width, {
        styled,
        items: totals.items && { ...totals.items, force: table.narrow },
      })
    : undefined;
  const narrow = table.narrow || totalsTable?.narrow === true;
  return {
    narrow,
    metadata: sectionLines(data.metadata, width, styled),
    header: data.rows.length ? table.header : [],
    details: data.rows.length ? table.body : ['No matching records.'],
    summary: options.staticOutput ? [] : summaryLines(pageSummary(options, data, page), width),
    totals: [
      ...sectionLines(data.totals ?? [], width, styled),
      ...(totalsTable ? [...totalsTable.header, ...totalsTable.body] : []),
    ],
    notes: noteLines([...(narrow ? [NARROW_NOTE] : []), ...(data.notes ?? [])], width, styled),
  };
}

export function isCompleteUsagePage(options: UsageTableOptions): boolean {
  const page = options.initialPage ?? 1;
  const total = options.initial.totalItems ?? options.totalItems;
  return (
    options.collectionComplete &&
    !options.initial.retryable &&
    page === 1 &&
    options.perPage > 0 &&
    Number.isSafeInteger(total) &&
    total >= 0 &&
    total <= options.perPage &&
    options.initial.rows.length === total &&
    options.initial.hasMore !== true
  );
}

/** Static and interactive output share fields, precision, ordering and width rules. */
export function usageOutputLines(
  options: UsageTableOptions,
  data: UsageTablePage,
  page: number,
  width: number,
  styled = false,
  heightFallback = false,
): string[] {
  const content = layout(options, data, page, width, styled);
  return [
    ...heading(options.title, width, styled, options.titleRule),
    ...content.metadata,
    ...content.header,
    ...content.details,
    ...content.summary,
    ...content.totals,
    ...(heightFallback
      ? noteLines(
          [...(content.narrow ? [NARROW_NOTE] : []), ...(data.notes ?? []), HEIGHT_NOTE],
          width,
          styled,
        )
      : content.notes),
  ];
}

function frame(
  options: UsageTableOptions,
  data: UsageTablePage,
  page: number,
  columns: number,
  rows: number,
  status: string,
  offset: number,
) {
  const width = Math.max(1, columns - (options.compact ? 1 : 2));
  const content = layout(options, data, page, width, true);
  const stickyHeader = content.header;
  const title = heading(options.title, width, true, options.titleRule);
  const statusLines = status ? wrapped([status], width) : [];
  const total = data.totalItems ?? options.totalItems;
  const navigation = wrapped(
    [
      [
        'q/↵ quit',
        page > 1 ? '← prev' : '',
        !data.totalCountUnavailable && page * options.perPage < total ? 'next →' : '',
        data.retryable ? 'r retry' : '',
        '↑/↓ scroll',
      ]
        .filter(Boolean)
        .join('  '),
    ],
    width,
  );
  const contentHeight =
    rows -
    1 -
    title.length -
    statusLines.length -
    content.summary.length -
    navigation.length -
    stickyHeader.length;
  const scrollTotals =
    options.compact && data.totalsTable && contentHeight - content.totals.length < 4;
  const totals = scrollTotals ? [] : content.totals;
  const scrollNotes = contentHeight - totals.length - content.notes.length < 2;
  const body = [
    ...content.metadata,
    ...content.details,
    ...(scrollTotals ? content.totals : []),
    ...(scrollNotes ? content.notes : []),
  ];
  const notes = scrollNotes ? [] : content.notes;
  const available = contentHeight - totals.length - notes.length;
  const canScroll = body.length > available;
  const rangeHeight = canScroll
    ? wrapped([`lines ${body.length}-${body.length}/${body.length}`], width).length
    : 0;
  // A transient page status can borrow the scroll indicator's line. Never
  // unmount a usable table just because a load or retry has started.
  const compactStatus = statusLines.length > 0 && available - rangeHeight < 1;
  // A wrapped error must remain fully readable by scrolling.
  const extraLines = compactStatus ? statusLines.slice(1) : [];
  body.unshift(...extraLines);
  const bodyHeight = compactStatus ? available + extraLines.length : available - rangeHeight;
  const needsStatic = !hasInteractiveTableHeight(rows) || bodyHeight < 1;
  const visible = Math.max(1, bodyHeight);
  const maximum = Math.max(0, body.length - visible);
  const safeOffset = Math.min(offset, maximum);
  const visibleBody = body.slice(safeOffset, safeOffset + visible);
  const metadataHeight = extraLines.length + content.metadata.length;
  const headerIndex = Math.max(0, metadataHeight - safeOffset);
  if (
    stickyHeader.length &&
    headerIndex < visibleBody.length &&
    safeOffset < metadataHeight + content.details.length
  ) {
    visibleBody.splice(headerIndex, 0, ...stickyHeader);
  }
  const range = canScroll
    ? wrapped(
        [`lines ${safeOffset + 1}-${Math.min(safeOffset + visible, body.length)}/${body.length}`],
        width,
      )
    : [];
  return {
    maximum,
    needsStatic,
    lines: [
      ...title,
      ...(compactStatus ? statusLines.slice(0, 1) : statusLines),
      ...visibleBody,
      ...content.summary,
      ...(compactStatus ? [] : range),
      ...navigation,
      ...totals,
      ...notes,
    ],
  };
}

/** Commit rows and their page metadata together, including cache visits and failed requests. */
export function UsageInteractiveTable(
  props: UsageTableOptions & { onStaticFallback: (data: UsageTablePage, page: number) => void },
) {
  const { exit } = useApp();
  const terminal = useTerminalSize();
  const firstPage = props.initialPage ?? 1;
  const cache = useRef(new Map([[firstPage, props.initial]]));
  const exiting = useRef(false);
  const activeLoad = useRef<AbortController | null>(null);
  const close = useCallback(() => {
    // Ink can still be restoring the main screen when a pending read settles.
    exiting.current = true;
    activeLoad.current?.abort();
    exit();
  }, [exit]);
  const [displayed, setDisplayed] = useState({ page: firstPage, data: props.initial });
  const [request, setRequest] = useState<{ page: number; retry: boolean } | null>(null);
  const [error, setError] = useState('');
  const [offset, setOffset] = useState(0);
  const current = frame(
    props,
    displayed.data,
    displayed.page,
    terminal.columns,
    terminal.rows,
    request ? `Loading page ${request.page}...` : error,
    offset,
  );

  useEffect(() => {
    setOffset((value) => Math.min(value, current.maximum));
  }, [current.maximum]);
  useEffect(() => {
    if (!current.needsStatic || exiting.current) return;
    props.onStaticFallback(displayed.data, displayed.page);
    close();
  }, [current.needsStatic, props, displayed, close]);
  useEffect(() => {
    if (exiting.current || !request) return;
    const { page, retry } = request;
    // Bypass the cache only for an explicit retry. A failed read leaves the old page usable.
    const saved = retry ? undefined : cache.current.get(page);
    if (saved) {
      const data = props.refreshPage?.(saved, page) ?? saved;
      cache.current.set(page, data);
      setDisplayed({ page, data });
      setRequest(null);
      return;
    }
    const controller = new AbortController();
    activeLoad.current = controller;
    props
      .loadPage(page, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        cache.current.set(page, data);
        setDisplayed({ page, data });
        setRequest(null);
      })
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return;
        // A failed page request can still recover a shared Total.
        if (props.refreshPage)
          setDisplayed((previous) => ({
            ...previous,
            data: props.refreshPage?.(previous.data, previous.page) ?? previous.data,
          }));
        setError(usagePageError(failure, page));
        setRequest(null);
      });
    return () => {
      controller.abort();
      activeLoad.current = null;
    };
  }, [request, props.loadPage, props.refreshPage]);

  useInput((input, key) => {
    if (exiting.current) return;
    // Ink can deliver repeated r keys and a trailing Ctrl+C or q in one chunk.
    // Honor cancellation before ignoring input during a pending read.
    if ((input === 'c' && key.ctrl) || input.includes('\x03')) {
      props.onInterrupt?.();
      close();
      return;
    }
    if (/^r*q$/.test(input) || key.return || key.escape) {
      close();
      return;
    }
    if (request) return;
    const move = (page: number, retry = false) => {
      setRequest({ page, retry });
      setError('');
      setOffset(0);
    };
    if (displayed.data.retryable && /^r+$/.test(input)) move(displayed.page, true);
    else if (
      (input === 'n' || key.rightArrow) &&
      !displayed.data.totalCountUnavailable &&
      displayed.page * props.perPage < (displayed.data.totalItems ?? props.totalItems)
    )
      move(displayed.page + 1);
    else if ((input === 'p' || key.leftArrow) && (displayed.page > 1 || error))
      move(Math.max(1, displayed.page - 1));
    else if (input === 'j' || key.downArrow)
      setOffset((value) => Math.min(current.maximum, value + 1));
    else if (input === 'k' || key.upArrow)
      setOffset((value) => Math.max(0, Math.min(value, current.maximum) - 1));
  });
  return current.needsStatic ? null : (
    <Box
      width={terminal.columns}
      paddingLeft={props.compact ? 0 : 2}
      flexDirection="column"
      minHeight={Math.max(1, terminal.rows - 1)}
    >
      {current.lines.map((line, index) => (
        <Text key={index}>{line || ' '}</Text>
      ))}
    </Box>
  );
}

export function usageTextLines(options: UsageTableOptions, width: number): string[] {
  const data = options.textPage ?? options.initial;
  const display = options.textPage
    ? { ...options, perPage: Math.max(1, data.rows.length) }
    : options;
  return usageOutputLines(display, data, options.initialPage ?? 1, width).map(stripAnsi);
}

export async function renderUsageTable(
  options: UsageTableOptions,
  format: 'table' | 'text',
): Promise<void> {
  const page = options.initialPage ?? 1;
  const width = Math.max(1, (process.stdout.columns || 120) - 2);
  const print = async (data: UsageTablePage, number: number, heightFallback = false) => {
    const lines = usageOutputLines(
      options,
      data,
      number,
      Math.max(1, (process.stdout.columns || 120) - 2),
      true,
      heightFallback,
    );
    await renderWithInk(
      <Box flexDirection="column">
        {lines.map((line, index) => (
          <Text key={index}>{line || ' '}</Text>
        ))}
      </Box>,
      options.compact ? { trailingNewline: false } : undefined,
    );
  };
  if (format === 'text' || !process.stdin.isTTY || !process.stdout.isTTY) {
    console.log(usageTextLines(options, width).join('\n'));
    return;
  }
  if (
    options.staticOutput ||
    isCompleteUsagePage(options) ||
    (!options.initial.rows.length && !options.initial.retryable)
  ) {
    await print(options.initial, page);
    return;
  }
  if (
    frame(
      options,
      options.initial,
      page,
      process.stdout.columns || 120,
      process.stdout.rows || 24,
      '',
      0,
    ).needsStatic
  ) {
    await print(options.initial, page, true);
    return;
  }
  let selected: { data: UsageTablePage; page: number } | undefined;
  await renderInteractive(
    <UsageInteractiveTable
      {...options}
      onStaticFallback={(data, number) => {
        selected = { data, page: number };
      }}
    />,
    options.compact ? { compactAltScreen: true } : undefined,
  );
  if (selected) await print(selected.data, selected.page, true);
}

import React, { useState, useEffect, useRef, useContext } from 'react';
import { Box, Text, useInput, useApp } from 'ink';
import { Table } from './Table.js';
import type { Column } from './Table.js';
import { Section } from './Section.js';
import { AltScreenContext } from './render.js';
import { isConHost } from './terminalCompat.js';
import { theme, colors } from './theme.js';
import { hasInteractiveTableHeight, useTerminalSize } from './useTerminalSize.js';
import { truncateByDisplayWidth, visibleWidth, wrapText } from './textWrap.js';
import { selectTableLayout, type TableData, type TableLineLayout } from './tableLayout.js';
import { CliError } from '../utils/errors.js';

export interface InteractiveTableProps {
  columns: Column[];
  totalItems: number;
  perPage: number;
  /** Async function to load rows for a given page number. */
  loadPage: (page: number) => Promise<Record<string, string>[]>;
  initialPage?: number;
  /** Pre-loaded rows for the initial page, shown immediately without loading state. */
  initialRows?: Record<string, string>[];
  /** Persistent footer row shown below every page (e.g. totals). */
  footer?: Record<string, string>;
  /** Section decoration */
  title?: string;
  titleDivider?: string;
  subtitle?: string;
  /** Single informational line rendered directly under the title. */
  note?: string | readonly string[];
  noteBelowTable?: boolean;
  /** Optional quota statistics and fixed header for responsive field layouts. */
  summary?: TableData & { narrow?: TableData };
  summaryLayout?: (table: TableData, width: number) => TableLineLayout | undefined;
  pageLines?: (
    rows: Record<string, string>[],
    width: number,
    page?: number,
  ) => string[] | TableLineLayout | undefined;
  fixedFooter?: boolean;
  /** Query scope, complete totals and diagnostics, preserved across pages. */
  contextLines?: string[];
  /** Per-page labels shown in status bar (e.g. period identifiers). */
  pageLabels?: string[];
  /** Metadata for the committed display page, including cached navigation. */
  pageNote?: (page: number) => string | null | undefined;
  /** Summary of the committed data page, independently of the viewport. */
  paginationSummary?: (page: number) => string | null | undefined;
  formatSummary?: (summary: string, page: number, width: number) => string[];
  footerNotes?: (page: number, width: number) => string[];
  /** Whole-table statistics stay outside the scrollable data viewport. */
  footerTotals?: (page: number, width: number) => string[];
  contentPadding?: number;
  /** Opt-in field layout; undefined keeps the table at the current width. */
  renderPageLines?: (
    rows: Record<string, string>[],
    width: number,
    page?: number,
  ) => string[] | undefined;
  /** Opt-in cancellation and deadline bridge for commands with a query context. */
  signal?: AbortSignal;
  onInterrupt?: () => void;
  onLoadError?: (error: unknown) => void;
  /** Reprint the committed page after restoring the main screen. */
  onStaticFallback?: (page: number) => void;
  exitOnLoadError?: boolean;
  onExit?: () => void;
}

/** Keep one body line below the terminal's full-screen clearing threshold. */
export function fixedTableFooterFits(
  terminalRows: number,
  footerRows: number,
  decorationRows: number,
): boolean {
  return decorationRows + 1 + footerRows < terminalRows;
}

/** Keep initial height checks and the interactive note fallback consistent. */
export function shouldScrollTableNotes(
  terminalRows: number,
  noteRows: number,
  footerRows: number,
): boolean {
  return noteRows > 0 && noteRows + footerRows > Math.max(1, terminalRows - 4);
}

export function InteractiveTable({
  columns,
  totalItems,
  perPage,
  loadPage,
  initialPage,
  initialRows,
  footer,
  title,
  titleDivider,
  subtitle,
  note,
  noteBelowTable = false,
  summary: supplementalSummary,
  summaryLayout,
  pageLines: renderDetailLines,
  fixedFooter = false,
  contextLines,
  pageLabels,
  pageNote,
  paginationSummary,
  formatSummary,
  footerNotes,
  footerTotals,
  contentPadding = 2,
  renderPageLines,
  signal,
  onInterrupt,
  onLoadError,
  onStaticFallback,
  exitOnLoadError = false,
  onExit,
}: InteractiveTableProps) {
  const { exit } = useApp();
  const { columns: termCols, rows: termRows } = useTerminalSize();
  const inAltScreen = useContext(AltScreenContext);
  const useWindowsMainScreen = process.platform === 'win32' && !inAltScreen;
  const frameWidth = termCols;
  const innerWidth = Math.max(1, frameWidth - contentPadding);
  const startPage = initialPage ?? 1;
  const [page, setPage] = useState(startPage);
  const hasInitialRows = initialRows != null && initialRows.length > 0;
  // Commit the displayed page and its rows together; the requested page may
  // change while the previous page remains visible during an async fetch.
  const [displayed, setDisplayed] = useState({
    page: startPage,
    rows: hasInitialRows ? initialRows : [],
  });
  const { rows } = displayed;
  const detailWidth = innerWidth;
  const pageDetail = renderDetailLines?.(rows, detailWidth, displayed.page);
  const detailHeader = Array.isArray(pageDetail) ? [] : (pageDetail?.header ?? []);
  const detailBody = Array.isArray(pageDetail) ? pageDetail : pageDetail?.lines;
  const detailLines = fixedFooter
    ? detailBody
    : detailBody?.flatMap((line) =>
        line
          .split('\n')
          .flatMap((part) =>
            visibleWidth(part) <= detailWidth ? [part] : wrapText(part, detailWidth),
          ),
      );
  const rowPageLines = detailLines ?? renderPageLines?.(rows, innerWidth, displayed.page);
  const [loading, setLoading] = useState(!hasInitialRows);
  const [error, setError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  // Row-level scroll position within the current page's viewport.
  const [scrollOffset, setScrollOffset] = useState(0);

  // Decoration rows reserved around the table viewport: title, table header,
  // separator, footer status bar, scroll hint, and surrounding margin.
  const pending = loading || (!error && page !== displayed.page);
  const displayNote = pageNote ? pageNote(displayed.page) : note;
  const heading = title && subtitle ? `${title}  ${theme.symbols.dot}  ${subtitle}` : title;
  const headingLines =
    (fixedFooter || !useWindowsMainScreen) && heading && visibleWidth(heading) >= innerWidth
      ? wrapText(heading, innerWidth)
      : undefined;
  const summaryTable = supplementalSummary
    ? selectTableLayout(supplementalSummary, innerWidth)
    : undefined;
  const summaryDetail = summaryTable && summaryLayout?.(summaryTable, innerWidth);
  const summaryHeight = summaryDetail
    ? summaryDetail.header.length + summaryDetail.lines.length + 1
    : summaryTable?.rows.length
      ? summaryTable.rows.length + 3
      : 0;
  const noteLines = (typeof displayNote === 'string' ? [displayNote] : (displayNote ?? []))
    .filter(Boolean)
    .flatMap((line) => (pageNote ? [line] : wrapText(line, innerWidth)));
  const context = contextLines?.flatMap((line) => wrapText(line, innerWidth)) ?? [];
  const totalPages = Math.ceil(totalItems / perPage);
  const summary = paginationSummary?.(displayed.page);
  const requestedSummaryLines = summary
    ? (formatSummary?.(summary, displayed.page, innerWidth) ?? wrapText(summary, innerWidth))
    : [];
  const requestedNotes = footerNotes?.(displayed.page, innerWidth) ?? [];
  const totals = footerTotals?.(displayed.page, innerWidth) ?? [];
  const navigation = (scroll: boolean) =>
    [
      totalPages > 0 && displayed.page > 1 ? '← prev' : '',
      displayed.page < totalPages ? 'next →' : '',
      scroll ? '↑/↓ scroll' : '',
      'q/↵ quit',
    ]
      .filter(Boolean)
      .join('  ');
  const extraHeadingRows = Math.max(0, (headingLines?.length ?? 1) - 1);
  const decorationRows =
    (title ? 1 + extraHeadingRows : 0) +
    (displayNote ? 1 : 0) +
    (summary && totalPages > 1 ? 1 : pending && rows.length > 0 && !error ? 1 : 0);
  const baseReserved =
    (summary
      ? decorationRows + 2
      : (displayNote ? 9 : 8) + extraHeadingRows + (pending && rows.length > 0 ? 1 : 0)) +
    totals.length;
  const contextualLines = context.length
    ? [
        ...context,
        '',
        ...(rowPageLines ??
          rows.flatMap((row) => [
            ...columns.flatMap((column) =>
              wrapText(`${column.header}: ${row[column.key] ?? '—'}`, innerWidth),
            ),
            '',
          ])),
      ]
    : [];
  const contextFooterRows = summary
    ? requestedSummaryLines.length +
      wrapText(navigation(true), innerWidth).length +
      wrapText(
        `lines ${contextualLines.length}-${contextualLines.length}/${contextualLines.length}`,
        innerWidth,
      ).length
    : 1;
  const contextReserved =
    (displayNote ? 9 : 8) + (pending && rows.length > 0 ? 1 : 0) + totals.length;
  const scrollContext =
    context.length >= Math.max(1, termRows - contextReserved - contextFooterRows);
  const bodyLines = scrollContext ? contextualLines : rowPageLines;
  const scrollFooter =
    bodyLines !== undefined &&
    shouldScrollTableNotes(
      termRows,
      requestedNotes.length,
      requestedSummaryLines.length + totals.length + wrapText(navigation(true), innerWidth).length,
    );
  const pageLines = scrollFooter ? [...bodyLines, ...requestedNotes] : bodyLines;
  const summaryLines = requestedSummaryLines;
  const notes = scrollFooter ? [] : requestedNotes;
  const contentCount = pageLines?.length ?? rows.length;
  const windowLabel = detailLines ? 'rows' : pageLines ? 'lines' : 'rows';
  const pageLabel = pageLabels?.[displayed.page - 1] ?? '';
  const pageInfo =
    totalItems > 0
      ? pageLabel
        ? `${pageLabel}  Page ${displayed.page}/${totalPages}`
        : `Page ${displayed.page}/${totalPages} (${totalItems} items)`
      : pageLabel;
  const fixedPage = (windowInfo: string) =>
    wrapText([pageInfo, windowInfo.trim()].filter(Boolean).join('  '), innerWidth);
  // Keep detail and supplemental views stable while switching between row layouts.
  const stackStandardFooter = Boolean(renderDetailLines || summaryTable || displayNote);
  const standardFooter = (windowInfo: string, scroll: boolean) => {
    const controls = navigation(scroll);
    const combined = [pageInfo, windowInfo.trim(), controls].filter(Boolean).join('  ');
    if (!stackStandardFooter && visibleWidth(combined) <= innerWidth) return [combined];
    return [
      ...wrapText(pageInfo, innerWidth),
      ...(windowInfo ? [truncateByDisplayWidth(windowInfo.trim(), innerWidth)] : []),
      ...wrapText(controls, innerWidth),
    ];
  };
  const reservedContext = scrollContext ? 0 : context.length;
  const reservedNotes = notes.length;
  const simpleFooterRows = summaryLines.length + wrapText(navigation(false), innerWidth).length;
  const fitsWithoutScroll =
    contentCount <=
    Math.max(1, termRows - baseReserved - reservedContext - reservedNotes - (simpleFooterRows - 1));
  // Reserve every physical footer line before choosing the content viewport.
  const footerRows = summary
    ? fitsWithoutScroll
      ? simpleFooterRows
      : summaryLines.length +
        wrapText(navigation(true), innerWidth).length +
        wrapText(`${windowLabel} ${contentCount}-${contentCount}/${contentCount}`, innerWidth)
          .length
    : standardFooter(`${windowLabel} ${contentCount}-${contentCount}/${contentCount}`, true).length;
  const supplementalRows =
    summaryHeight +
    detailHeader.length +
    Math.max(0, noteLines.length - Number(Boolean(displayNote)));
  const fixedLines =
    1 +
    (headingLines?.length ?? Number(Boolean(title))) +
    (detailLines ? detailHeader.length : 2 + (footer ? 2 : 0)) +
    summaryHeight +
    noteLines.length +
    Number(pending && rows.length > 0 && !error);
  const fixedNeedsScroll =
    contentCount >
    termRows - fixedLines - fixedPage('').length - wrapText(navigation(false), innerWidth).length;
  const reserved = fixedFooter
    ? fixedLines +
      fixedPage(
        fixedNeedsScroll ? `${windowLabel} ${contentCount}-${contentCount}/${contentCount}` : '',
      ).length +
      wrapText(navigation(fixedNeedsScroll), innerWidth).length
    : baseReserved + reservedContext + reservedNotes + footerRows - 1 + supplementalRows;
  const visibleRows = Math.max(1, termRows - reserved);
  const maxOffset = Math.max(0, contentCount - visibleRows);
  // Use Map to cache already-loaded page data
  const pageCacheRef = useRef(new Map<number, Record<string, string>[]>());
  // Write initialRows to cache on first render
  const initializedRef = useRef(false);
  const staticFallbackRef = useRef(false);
  if (!initializedRef.current && hasInitialRows) {
    pageCacheRef.current.set(startPage, initialRows);
    initializedRef.current = true;
  }

  useEffect(() => {
    setScrollOffset((offset) => Math.min(offset, maxOffset));
  }, [maxOffset]);

  useEffect(() => {
    if (!signal) return;
    const stop = () => exit();
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
    return () => signal.removeEventListener('abort', stop);
  }, [signal, exit]);

  // Clamp initial page to valid range
  useEffect(() => {
    if (page > totalPages && totalPages > 0) {
      setPage(totalPages);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentionally clamp only when totalPages changes; including 'page' would cause infinite loop
  }, [totalPages]);

  useEffect(() => {
    let cancelled = false;
    const cache = pageCacheRef.current;

    if (cache.has(page)) {
      setDisplayed({ page, rows: cache.get(page)! });
      setLoading(false);
      setError(null);
      return;
    }

    setLoading(true);
    setError(null);
    loadPage(page)
      .then((newRows) => {
        if (!cancelled && !staticFallbackRef.current) {
          cache.set(page, newRows);
          setDisplayed({ page, rows: newRows });
          setLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled && !staticFallbackRef.current) {
          // If the error is a CliError, show only the user-friendly message
          // (no internal URLs / response bodies leaking into the UI)
          const message =
            err instanceof CliError
              ? err.message
              : err instanceof Error
                ? err.message
                : String(err);
          setError(`${message} (page ${page})`);
          setLoading(false);
          if (onLoadError) {
            onLoadError(err);
            if (exitOnLoadError) exit();
          }
        }
      });

    return () => {
      cancelled = true;
    };
  }, [page, loadAttempt, loadPage, onLoadError, exitOnLoadError, exit]);

  useInput((input, key) => {
    if (staticFallbackRef.current) return;
    // Ctrl+C: explicit exit. With exitOnCtrlC: false at the renderer level,
    // each interactive component must opt in or the signal is silently swallowed.
    if (input === 'c' && key.ctrl) {
      onInterrupt?.();
      exit();
      return;
    }

    // Exit: q, Escape, or Enter
    if (input === 'q' || key.escape || key.return) {
      onExit?.();
      exit();
      return;
    }

    if (pending) return; // Ignore navigation while loading

    // Navigate: → or 'n' for next page (reset viewport to top of new page)
    if ((input === 'n' || key.rightArrow) && displayed.page < totalPages) {
      if (page === displayed.page + 1) setLoadAttempt((attempt) => attempt + 1);
      setPage(displayed.page + 1);
      setError(null);
      setScrollOffset(0);
      return;
    }

    // Navigate: ← or 'p' for previous page (reset viewport to top of new page)
    if (
      (input === 'p' || key.leftArrow) &&
      totalPages > 0 &&
      (displayed.page > 1 || page !== displayed.page)
    ) {
      const previousPage = Math.max(1, displayed.page - 1);
      if (page === previousPage) setLoadAttempt((attempt) => attempt + 1);
      setPage(previousPage);
      setError(null);
      setScrollOffset(0);
      return;
    }

    // Scroll viewport up: ↑ or 'k'
    if (input === 'k' || key.upArrow) {
      setScrollOffset((o) => Math.max(0, Math.min(o, maxOffset) - 1));
      return;
    }

    // Scroll viewport down: ↓ or 'j'
    if (input === 'j' || key.downArrow) {
      setScrollOffset((o) => Math.min(maxOffset, o + 1));
      return;
    }

    // All other keys are intentionally ignored / consumed.
    // No-op: prevents unrecognized keystrokes from leaking to stdin.
  });

  // Viewport: render only the slice of the current page that fits the terminal.
  const canScroll = contentCount > visibleRows;
  const safeOffset = Math.min(scrollOffset, maxOffset);
  const visibleData = rows.slice(safeOffset, safeOffset + visibleRows);
  const visibleLines = pageLines?.slice(safeOffset, safeOffset + visibleRows);

  const sectionTitle = title ?? 'Models';
  const windowInfo = canScroll
    ? `  ${windowLabel} ${safeOffset + 1}-${safeOffset + (visibleLines?.length ?? visibleData.length)}/${contentCount}`
    : '';
  const completeFooter = fixedFooter
    ? [...fixedPage(windowInfo), ...wrapText(navigation(canScroll), innerWidth)]
    : summary
      ? [
          ...summaryLines,
          ...(canScroll ? wrapText(windowInfo.trim(), innerWidth) : []),
          ...wrapText(navigation(canScroll), innerWidth),
        ]
      : standardFooter(windowInfo, canScroll);

  const statisticsOverflow =
    (totals.length > 0 || Boolean(summary)) &&
    !fixedTableFooterFits(
      termRows,
      completeFooter.length + totals.length + notes.length,
      decorationRows + (summary ? reservedContext : 0),
    );
  const supplementalOverflow =
    Boolean(onStaticFallback) &&
    (fixedFooter || summaryHeight > 0 || noteBelowTable) &&
    reserved >= termRows;
  const needsStaticFallback =
    !hasInteractiveTableHeight(termRows) || statisticsOverflow || supplementalOverflow;
  useEffect(() => {
    if (!needsStaticFallback || signal?.aborted || staticFallbackRef.current) return;
    staticFallbackRef.current = true;
    onStaticFallback?.(displayed.page);
    exit();
  }, [needsStaticFallback, displayed.page, onStaticFallback, signal, exit]);

  if (needsStaticFallback) return null;

  const safeMinHeight =
    !fixedFooter && inAltScreen
      ? Math.max(1, termRows - 1)
      : (fixedFooter ? isConHost() : useWindowsMainScreen)
        ? termRows
        : undefined;

  const noteContent = noteLines.length > 0 && (
    <Box paddingLeft={contentPadding} flexDirection="column">
      {noteLines.map((line, index) => (
        <Text key={index} color={colors.warning} wrap="truncate-end">
          {line || ' '}
        </Text>
      ))}
    </Box>
  );
  const supplemental = (
    <>
      {summaryTable && summaryTable.rows.length > 0 && (
        <Box paddingLeft={contentPadding} marginBottom={1} flexDirection="column">
          {summaryDetail ? (
            [...summaryDetail.header, ...summaryDetail.lines].map((line, index) => (
              <Text key={index} wrap="truncate-end">
                {line || ' '}
              </Text>
            ))
          ) : (
            <Table
              columns={summaryTable.columns}
              data={summaryTable.rows}
              paddingLeft={0}
              truncate
              maxTotalWidth={innerWidth}
            />
          )}
        </Box>
      )}
      {!noteBelowTable && noteContent}
    </>
  );

  return (
    <Box flexDirection="column" width={frameWidth} minHeight={safeMinHeight}>
      {/* Title - dynamic render to avoid Static residue on resize */}
      {headingLines ? (
        <Box paddingLeft={contentPadding} flexDirection="column">
          {headingLines.map((line, index) => (
            <Text key={index} bold color={colors.brand} wrap="truncate-end">
              {line || ' '}
            </Text>
          ))}
        </Box>
      ) : (
        title && (
          <Section
            title={sectionTitle}
            subtitle={subtitle}
            footer=""
            maxWidth={frameWidth}
            paddingLeft={contentPadding}
            titleDivider={titleDivider}
          >
            <Box />
          </Section>
        )
      )}
      {!fixedFooter && supplemental}

      {context.length > 0 && !scrollContext && (
        <Box paddingLeft={contentPadding} flexDirection="column">
          {context.map((line, index) => (
            <Text key={index}>{line || ' '}</Text>
          ))}
        </Box>
      )}

      {/* Table content */}
      {pending && rows.length > 0 && !error && (
        <Box paddingLeft={contentPadding}>
          <Text wrap="truncate-end">{theme.info(`Loading page ${page}...`)}</Text>
        </Box>
      )}
      {loading && rows.length === 0 ? (
        <Box paddingLeft={contentPadding}>
          <Text wrap="truncate-end">{theme.info(`Loading page ${page}...`)}</Text>
        </Box>
      ) : error ? (
        <Box paddingLeft={contentPadding}>
          <Text wrap="truncate-end">{theme.error(`${theme.symbols.fail} Error: ${error}`)}</Text>
        </Box>
      ) : (
        <Box paddingLeft={contentPadding} flexDirection="column">
          {visibleLines ? (
            [...detailHeader, ...visibleLines].map((line, index) => (
              <Text key={index} wrap="truncate-end">
                {line || ' '}
              </Text>
            ))
          ) : (
            <Table
              columns={columns}
              data={visibleData}
              footer={footer}
              paddingLeft={0}
              truncate
              maxTotalWidth={innerWidth}
            />
          )}
        </Box>
      )}

      {/* Footer with page info */}
      <Box paddingLeft={contentPadding} flexDirection="column">
        {completeFooter.map((line, index) => (
          <Text key={index} wrap="truncate-end">
            {theme.muted(line || ' ')}
          </Text>
        ))}
        {totals.map((line, index) => (
          <Text key={`total-${index}`} wrap="truncate-end">
            {line || ' '}
          </Text>
        ))}
        {notes.map((line, index) => (
          <Text key={`note-${index}`} wrap="truncate-end">
            {theme.muted(line || ' ')}
          </Text>
        ))}
      </Box>
      {fixedFooter && supplemental}
      {noteBelowTable && noteContent}
    </Box>
  );
}

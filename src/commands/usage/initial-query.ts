/** Own Ctrl+C only while a Usage command is waiting for its first result. */
import type { ResolvedFormat } from '../../types/config.js';
import { withSpinner } from '../../ui/spinner.js';
import { beginCommandInterrupt } from '../../utils/command-interrupt.js';

/**
 * Run an interruptible query before handing input to the interactive table.
 * @param label Spinner label for interactive output.
 * @param format Resolved command output format.
 * @param query Read operation that forwards cancellation to all its requests.
 * @returns The initial result unless the user cancelled the query.
 * @throws The cancellation reason or the request error.
 */
export async function runInitialUsageQuery<T>(
  label: string,
  format: ResolvedFormat,
  query: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const { signal, dispose } = beginCommandInterrupt();
  try {
    const read = () => query(signal);
    const result = format === 'text' ? await read() : await withSpinner(label, read, format);
    // A response can settle just after Ctrl+C even when the transport supports abort.
    signal.throwIfAborted();
    return result;
  } finally {
    dispose();
  }
}

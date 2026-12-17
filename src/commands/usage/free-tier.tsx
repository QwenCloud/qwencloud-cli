import type { Command } from 'commander';
import { resolveFormatFromCommand, outputJSON } from '../../output/format.js';
import { getEffectiveConfig } from '../../config/manager.js';
import { formatCmd } from '../../utils/runtime-mode.js';

/** A discoverable migration notice, with no authentication or business query. */
export function usageFreeTierAction(
  cmd: Command,
  _getClient?: unknown,
): (...args: unknown[]) => Promise<void> {
  return async function (this: Command) {
    const format = resolveFormatFromCommand(this ?? cmd, getEffectiveConfig());
    const note =
      'usage free-tier is deprecated and will be removed in a future stable release, please apply `' +
      formatCmd('benefit free-tier') +
      '` instead.';
    if (format === 'json') outputJSON({ note });
    else console.log('Note: ' + note);
  };
}

import { InvalidArgumentError, type Command } from 'commander';
import { isHelpInvocation, isHelpRequest } from '../../utils/cli-help.js';
import { parseUsageWorkspaceId, USAGE_LOG_PERIODS } from '../../utils/usage-query.js';
import { theme } from '../../ui/theme.js';
import { formatHelp } from '../../output/help-formatter.js';
import { visibleWidth, wrapText } from '../../ui/textWrap.js';
import { formatCmd } from '../../utils/runtime-mode.js';

type UsageNote = string | { label: string; command: string; intro?: string };

const usageNotes = new WeakMap<Command, readonly UsageNote[]>();

const workspaceRegionNote = 'Workspace usage queries cover only Singapore (ap-southeast-1).';

const workspaceListNote = {
  label: 'List workspaces for the current account',
  command: 'workspace list',
};

export const usageWorkspaceMainNotes = [
  workspaceRegionNote,
  'Workspace-scoped queries use --workspace <workspace-id>. If omitted, the default workspace is resolved from the business workspace list. Omitting --workspace does not query all workspaces.',
  workspaceListNote,
  'Token Plan usage in summary is not filtered by workspace.',
];

const usageWorkspaceDescriptions = {
  summary: 'Filter PAYG usage by workspace ID.',
  payg: 'Query PAYG consumption in this workspace.',
  breakdown: "Query the selected model's PAYG consumption in this workspace.",
  logs: 'Query PAYG call logs in this workspace.',
};

const usageWorkspaceNotes = {
  summary:
    'Token Plan usage is workspace-independent. Changing or omitting --workspace does not change its scope.',
  payg: 'Rows and totals cover the selected workspace, not all workspaces.',
  breakdown: 'PAYG only; Token Plan usage is not supported.',
  logs: 'PAYG only; Token Plan usage is not supported. Request-ID lookups remain scoped to the selected workspace.',
};

/** Attach supplementary guidance to Usage help. */
export function addUsageNotesHelp(cmd: Command, notes: readonly UsageNote[]): void {
  usageNotes.set(cmd, notes);
}

/** Place guidance after examples, using bullets for multiple notes. */
export function usageNotesHelpLines(cmd: Command, includeSubcommandHint = false): string[] {
  const registeredNotes = usageNotes.get(cmd) ?? [];
  const notes = includeSubcommandHint
    ? [
        ...registeredNotes,
        { label: 'Subcommand help', command: `${cmd.name()} <subcommand> --help` },
      ]
    : registeredNotes;
  if (notes.length === 0) return [];
  const label = '  ' + theme.help.sectionTitle(notes.length === 1 ? 'Note:' : 'Notes:');
  if (notes.length === 1)
    return wrapUsageNote(notes[0], Math.max(1, usageHelpWidth(cmd) - 8)).map(
      (line, index) => (index === 0 ? label + ' ' : '        ') + line,
    );
  return [label, ...usageBulletHelpLines(cmd, notes)];
}

function usageBulletHelpLines(cmd: Command, items: readonly UsageNote[]): string[] {
  return items.flatMap((item) =>
    wrapUsageNote(item, Math.max(1, usageHelpWidth(cmd) - 6)).map(
      (line, index) => (index === 0 ? '    - ' : '      ') + line,
    ),
  );
}

function wrapUsageNote(note: UsageNote, width: number): string[] {
  if (typeof note === 'string') return wrapText(note, width);
  const label = `${note.label}:`;
  const command = formatCmd(note.command);
  const styleCommand = theme.help.commandName;
  const reference =
    visibleWidth(`${label} ${command}`) <= width
      ? [`${label} ${styleCommand(command)}`]
      : [...wrapText(label, width), ...wrapText(command, width).map((line) => styleCommand(line))];
  return note.intro ? [...wrapText(note.intro, width), ...reference] : reference;
}

export function configureUsageOptionsHelp(
  cmd: Command,
  mode: 'summary' | 'payg' | 'breakdown' | 'logs',
): void {
  cmd.option(
    '--workspace <workspace-id>',
    usageWorkspaceDescriptions[mode] +
      ' Defaults to the workspace marked as default in the business workspace list.',
    (value: string, previous: string | undefined) => {
      if (previous !== undefined)
        throw new InvalidArgumentError('Specify --workspace at most once.');
      // Only a separate help token is handled by the root preAction guard.
      // An attached value such as --workspace=--help remains an invalid ID.
      if (isHelpRequest(value)) {
        let root = cmd;
        while (root.parent) root = root.parent;
        const args = (root as Command & { rawArgs?: string[] }).rawArgs ?? [];
        if (isHelpInvocation(args)) return value;
      }
      try {
        return parseUsageWorkspaceId(value);
      } catch (error) {
        throw new InvalidArgumentError((error as Error).message);
      }
    },
  );
  addUsageNotesHelp(cmd, [
    workspaceRegionNote,
    ...(usageNotes.get(cmd) ?? []),
    usageWorkspaceNotes[mode],
    'Omitting --workspace selects the default workspace, not all workspaces. An invalid or inaccessible workspace is an error; no fallback is performed.',
    workspaceListNote,
    'Replace $WORKSPACE_ID with an ID from workspace list. In the REPL, enter the ID directly.',
  ]);
  const periods =
    mode === 'logs' ? USAGE_LOG_PERIODS : ['1h', '3h', '6h', '24h', 'today', 'yesterday', 'week'];
  const choices: Record<string, string[]> = {
    '--period': periods,
    '--format': ['json', 'table', 'text', 'auto'],
    '--granularity': ['minute', 'hour', 'day'],
    '--sort-field': ['callCount', 'callSuccessCount'],
    '--sort-order': ['asc', 'desc', 'none'],
  };
  const [rangeLabel, startLabel, endLabel] = {
    summary: ['PAYG date range', 'PAYG start date', 'PAYG end date'],
    payg: ['Date range', 'Start date', 'End date'],
    breakdown: ['Date range', 'Start date', 'End date'],
    logs: ['Time range', 'Start time', 'End time'],
  }[mode];
  const rangeConflicts =
    mode === 'payg' || mode === 'breakdown' ? '--period or --days' : '--period';
  const descriptions: Record<string, string> = {
    '--period':
      mode === 'logs'
        ? `${rangeLabel}. Maximum range: 14 local days. h/d presets are rolling windows ending now (elapsed hours or local days). Default: last 336 elapsed hours.`
        : `${rangeLabel}. Calendar presets use local time. Default: week.`,
    '--format': 'Output format. Default: auto.',
    '--granularity':
      'Group results by time bucket. The available buckets and default depend on the selected range. Does not change the query range.',
    '--sort-field': 'Sort field. Default: callCount.',
    '--sort-order': 'Sort order. Default: desc; none omits backend sorting.',
  };
  for (const option of cmd.options) {
    if (option.long && choices[option.long])
      option.description =
        descriptions[option.long] + '\nAllowed values: ' + choices[option.long].join(', ');
    if (option.long === '--from')
      option.description =
        mode === 'logs'
          ? `${startLabel} (YYYY-MM-DD in local time or RFC3339). Requires --to. Cannot combine with --period. Range must not exceed 14 local days. Start must be within the last 14 local calendar dates.`
          : `${startLabel} (YYYY-MM-DD in local time or RFC3339, inclusive). Requires --to. Cannot combine with ${rangeConflicts}.` +
            ' Maximum range: 14 local days. Start must be within the last 14 local calendar dates.';
    if (option.long === '--to')
      option.description =
        mode === 'logs'
          ? `${endLabel} (YYYY-MM-DD in local time or RFC3339). Requires --from. Cannot combine with --period. Date-only values include that local calendar day.`
          : `${endLabel} (YYYY-MM-DD in local time or RFC3339). Requires --from. A date includes that local day. Cannot combine with ${rangeConflicts}.`;
    if (option.long === '--days')
      option.description =
        'Previous N local days, ending now (1..14). Cannot combine with --period or --from/--to.';
  }
}

/** Apply width-aware layout only to the declared consumption commands. */
export function formatUsageHelp(cmd: Command): string {
  const hintInNotes = cmd.parent?.parent === null && cmd.name() === 'usage';
  return formatHelp(cmd, {
    width: usageHelpWidth(cmd),
    notes: usageNotesHelpLines(cmd, hintInNotes),
    hintInNotes,
  });
}

/** Keep Usage help paragraphs and sections within the standard help width. */
function usageHelpWidth(cmd: Command): number {
  const requested = cmd.createHelp().helpWidth;
  const configured =
    typeof requested === 'number' && Number.isFinite(requested) && requested > 0
      ? Math.min(Math.floor(requested), 80)
      : 80;
  const columns = process.stdout.columns;
  return Number.isFinite(columns) && columns > 1
    ? Math.max(1, Math.min(configured, Math.floor(columns) - 1))
    : configured;
}

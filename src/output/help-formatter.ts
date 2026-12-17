import { Command } from 'commander';
import {
  isHiddenCommand,
  getCommandArgs,
  getCommandExamples,
  getCommandHelpGroup,
  getCommandHelpOrder,
  getLongDescription,
  usesCompactHelp,
} from '../utils/commander-helpers.js';
import { isReplMode } from '../utils/runtime-mode.js';
import { theme } from '../ui/theme.js';
import { formatHelpEntry, formatHelpParagraph, resolveHelpWidth } from '../ui/help.js';

// ---------------------------------------------------------------------------
// Custom help formatter for CLI help output
// ---------------------------------------------------------------------------

function padCmd(name: string, width: number): string {
  return name.padEnd(width);
}

type HelpLayout = { width: number; notes: readonly string[]; hintInNotes: boolean };

function styleSectionTitle(text: string): string {
  return isReplMode() ? theme.help.sectionTitle(text) : text;
}

function styleGroupTitle(text: string): string {
  return isReplMode() ? theme.help.groupTitle(text) : text;
}

function styleCommandName(text: string): string {
  return isReplMode() ? theme.help.commandName(text) : text;
}

function commandNameWithArgs(cmd: Command): string {
  const args = getCommandArgs(cmd);
  const argStr = args.length
    ? args.map((a) => (a.required ? `<${a.name()}>` : `[${a.name()}]`)).join(' ')
    : '';
  return cmd.name() + (argStr ? ' ' + argStr : '');
}

function commandHelpOrder(cmd: Command): number {
  return getCommandHelpOrder(cmd) ?? Number.MAX_SAFE_INTEGER;
}

function compareCommands(a: Command, b: Command): number {
  return commandHelpOrder(a) - commandHelpOrder(b) || a.name().localeCompare(b.name());
}

function commandNameMaxLength(commands: Command[]): number {
  return Math.max(...commands.map((cmd) => commandNameWithArgs(cmd).length));
}

function formatCommandRow(cmd: Command, maxLen: number, indent: string, width?: number): string[] {
  const name = commandNameWithArgs(cmd);
  if (width === undefined) {
    return [`${indent}${styleCommandName(padCmd(name, maxLen + 4))}${cmd.description()}`];
  }
  return formatHelpEntry(name, maxLen, cmd.description(), indent, width, styleCommandName, true);
}

/** Build a fully custom help string for a Command. */
export function formatHelp(cmd: Command, layout?: HelpLayout): string {
  const lines: string[] = [];
  const indent = '  ';
  const width = layout?.width;
  const helpWidth = width ?? resolveHelpWidth(cmd.createHelp());

  // --- Usage line ---
  // In REPL mode, strip the root program name ('qwencloud') so help reads
  // "Usage: models …" instead of "Usage: qwencloud models …".
  const isRoot = !cmd.parent;
  const fullName = isReplMode() && isRoot ? '' : cmd.name();
  const ancestors: string[] = [];
  let p = cmd.parent;
  while (p) {
    // Skip the root program name in REPL mode
    if (!(isReplMode() && !p.parent)) {
      ancestors.unshift(p.name());
    }
    p = p.parent;
  }
  const compact =
    Boolean(layout) ||
    usesCompactHelp(cmd) ||
    cmd.name() === 'benefit' ||
    ancestors.includes('benefit');
  const prefix = ancestors.length ? ancestors.join(' ') + ' ' : '';
  const visibleSubs = cmd.commands.filter((c) => !isHiddenCommand(c));
  const shouldGroupRootCommands = isRoot && visibleSubs.some((c) => getCommandHelpGroup(c));
  const subs = shouldGroupRootCommands ? [...visibleSubs].sort(compareCommands) : visibleSubs;
  const hasSubcommands = subs.length > 0;
  // A command is "root" when it has no parent (the actual program root).
  // In REPL mode ancestors may be empty even for L1 commands (models, auth …)
  // because the root name is stripped, so use `isRoot` for level detection.

  // Determine usage suffix
  const args = getCommandArgs(cmd);
  const argToken = (a: { name: () => string; variadic: boolean }): string =>
    a.variadic ? `${a.name()}...` : a.name();
  const argParts = args.map((a) => (a.required ? `<${argToken(a)}>` : `[${argToken(a)}]`));
  let usageSuffix: string;
  if (isRoot && hasSubcommands) {
    // L0: qwencloud <command> [flags]
    usageSuffix = '<command> [flags]';
  } else if (hasSubcommands) {
    // A command can own positional arguments and subcommands at once; show the
    // positionals before <subcommand> so the invocation order reads correctly.
    usageSuffix = [...argParts, '<subcommand> [flags]'].join(' ');
  } else {
    usageSuffix = [...argParts, '[flags]'].join(' ');
  }

  const namePart = [prefix, fullName].filter(Boolean).join('');
  const usageLine = `Usage: ${namePart ? namePart + ' ' : ''}${usageSuffix}`;
  lines.push(
    ...(width === undefined
      ? [`${indent}${usageLine}`]
      : formatHelpParagraph(usageLine, indent, width)),
  );
  lines.push('');

  // --- Description ---
  const desc = getLongDescription(cmd);
  if (desc) {
    lines.push(...(compact ? formatHelpParagraph(desc, indent, helpWidth) : [`${indent}${desc}`]));
    lines.push('');
  }

  // --- Arguments ---
  // Only positional arguments that carry a description are surfaced; commands
  // whose positionals are purely structural keep their prior help untouched.
  const describedArgs = args.filter((a) => a.description);
  if (describedArgs.length > 0) {
    lines.push(`${indent}${styleSectionTitle('Arguments:')}`);
    const maxArgLen = Math.max(...describedArgs.map((a) => a.name().length));
    for (const a of describedArgs) {
      lines.push(
        ...(compact
          ? formatHelpEntry(
              a.name(),
              maxArgLen,
              a.description,
              `${indent}  `,
              helpWidth,
              undefined,
              true,
            )
          : [`${indent}  ${padCmd(a.name(), maxArgLen + 4)}${a.description}`]),
      );
    }
    lines.push('');
  }

  // --- Subcommands / Commands ---
  if (hasSubcommands) {
    const label = isRoot ? 'Commands' : 'Subcommands';
    lines.push(`${indent}${styleSectionTitle(`${label}:`)}`);

    const maxLen = commandNameMaxLength(subs);

    if (shouldGroupRootCommands) {
      const groups = new Map<string, Command[]>();
      for (const sub of subs) {
        const groupName = getCommandHelpGroup(sub) ?? 'Other';
        const group = groups.get(groupName) ?? [];
        group.push(sub);
        groups.set(groupName, group);
      }

      const groupedEntries = [...groups.entries()].sort(([, a], [, b]) => {
        const firstA = a[0] ? commandHelpOrder(a[0]) : Number.MAX_SAFE_INTEGER;
        const firstB = b[0] ? commandHelpOrder(b[0]) : Number.MAX_SAFE_INTEGER;
        return firstA - firstB;
      });

      for (const [groupName, groupCommands] of groupedEntries) {
        lines.push(`${indent}  ${styleGroupTitle(`${groupName}:`)}`);
        for (const sub of groupCommands.sort(compareCommands)) {
          lines.push(...formatCommandRow(sub, maxLen, `${indent}    `, width));
        }
      }
    } else {
      for (const sub of subs) {
        lines.push(...formatCommandRow(sub, maxLen, `${indent}  `, width));
      }
    }
    lines.push('');
  }

  // --- Flags ---
  lines.push(`${indent}${styleSectionTitle('Flags:')}`);
  // Collect visible options + always include -h, --help
  const opts = cmd.options.filter((o) => !o.hidden);
  // Build flag entries: regular opts, -h/--help, then -v/--version at end
  type FlagEntry = { flags: string; desc: string };
  const flagEntries: FlagEntry[] = [];
  // Regular options (non-version, non-help)
  for (const o of opts) {
    if (o.long === '--version') continue; // will be appended at end
    flagEntries.push({ flags: o.flags, desc: o.description });
  }
  flagEntries.push({ flags: '-h, --help', desc: 'Show this help' });
  // Version flag last (only on top-level)
  const versionOpt = opts.find((o) => o.long === '--version');
  if (versionOpt) {
    flagEntries.push({ flags: versionOpt.flags, desc: versionOpt.description });
  }
  const maxOptLen = Math.max(...flagEntries.map((f) => f.flags.length));
  for (const f of flagEntries) {
    lines.push(
      ...(compact
        ? formatHelpEntry(f.flags, maxOptLen, f.desc, `${indent}  `, helpWidth, undefined, true)
        : [`${indent}  ${padCmd(f.flags, maxOptLen + 4)}${f.desc}`]),
    );
  }
  lines.push('');

  // --- Examples (stored via .summary()) ---
  const examples = getCommandExamples(cmd);
  if (examples.length > 0) {
    lines.push(`${indent}${styleSectionTitle('Examples:')}`);
    for (const ex of examples) {
      lines.push(`${indent}  ${ex}`);
    }
    lines.push('');
  }

  // --- Footer ---
  if (layout?.notes.length) lines.push(...layout.notes);
  if (hasSubcommands && !layout?.hintInNotes) {
    if (isRoot) {
      lines.push(
        `${indent}Run ${fullName ? fullName + ' ' : ''}<command> --help for command-specific help.`,
      );
    } else {
      const cmdPath = [prefix, fullName].filter(Boolean).join('');
      lines.push(
        `${indent}Run ${cmdPath ? cmdPath + ' ' : ''}<subcommand> --help for subcommand-specific help.`,
      );
    }
  }

  // Trailing newline ensures terminals show a clean prompt after `--help`.
  return lines.join('\n') + '\n';
}

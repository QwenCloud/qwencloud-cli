import { Command } from 'commander';
import { theme } from '../ui/theme.js';
import { isReplMode } from './runtime-mode.js';
import { formatAllowedValuesHelp, formatHelpParagraph, resolveHelpWidth } from '../ui/help.js';

const compactHelpCommands = new WeakSet<Command>();

export function usesCompactHelp(cmd: Command): boolean {
  return compactHelpCommands.has(cmd);
}

// ── Commander internal property helpers — centralized for upgrade safety ──────

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Commander internal access
type AnyCommand = any;

export function isHiddenCommand(cmd: Command): boolean {
  return (cmd as AnyCommand)._hidden === true;
}

// getCommandArgs reads commander's public `registeredArguments` (no underscore
// prefix), so production property mangling cannot break positional-arg lookup.
export function getCommandArgs(
  cmd: Command,
): Array<{ name: () => string; required: boolean; description: string; variadic: boolean }> {
  return (
    ((cmd as AnyCommand).registeredArguments as Array<{
      name: () => string;
      required: boolean;
      description: string;
      variadic: boolean;
    }>) ?? []
  );
}

export function getCommandExamples(cmd: Command): string[] {
  return ((cmd as AnyCommand)._examples as string[]) ?? [];
}

export function getCommandHelpGroup(cmd: Command): string | undefined {
  return (cmd as AnyCommand)._helpGroup as string | undefined;
}

export function getCommandHelpOrder(cmd: Command): number | undefined {
  return (cmd as AnyCommand)._helpOrder as number | undefined;
}

export function setCommandHidden(cmd: Command, hidden: boolean): void {
  (cmd as AnyCommand)._hidden = hidden;
}

export function setCommandHelpMetadata(cmd: Command, group: string, order: number): void {
  (cmd as AnyCommand)._helpGroup = group;
  (cmd as AnyCommand)._helpOrder = order;
}

export function setLongDescription(cmd: Command, desc: string): void {
  (cmd as AnyCommand)._longDescription = desc;
}

export function getLongDescription(cmd: Command): string {
  return ((cmd as AnyCommand)._longDescription as string) || cmd.description();
}

export function addExamples(cmd: Command, examples: string[]): void {
  (cmd as AnyCommand)._examples = examples;
}

/** Add value lists only to declared command paths. */
export function setAllowedValuesHelp(
  root: Command,
  valuesByPath: Record<string, Record<string, readonly string[]>>,
  path = root.name(),
): void {
  const scopedValues = valuesByPath[path];
  if (scopedValues) {
    compactHelpCommands.add(root);
    for (const option of root.options) {
      if (option.hidden) continue;
      const values =
        scopedValues[option.long ?? ''] ??
        option.argChoices ??
        (option.long === '--format' ? ['table', 'json', 'text', 'auto'] : undefined);
      if (values?.length && !option.description.includes('Allowed values:')) {
        option.description += `\n${formatAllowedValuesHelp(values)}`;
      }
    }
  }
  for (const child of root.commands)
    setAllowedValuesHelp(child, valuesByPath, `${path} ${child.name()}`);
}

/** Wrap shared flag rules to the active terminal without changing other commands. */
export function addHelpSection(cmd: Command, title: string, paragraphs: readonly string[]): void {
  compactHelpCommands.add(cmd);
  cmd.addHelpText('after', ({ command }) => {
    const helpWidth = resolveHelpWidth(command.createHelp());
    const isNotesList = paragraphs.length > 1 && (title === 'Note' || title === 'Notes');
    const heading = `${isNotesList ? 'Notes' : title}:`;
    const indent = '    ';
    const itemIndent = `${indent}  `;
    const body = isNotesList
      ? paragraphs.flatMap((paragraph) =>
          formatHelpParagraph(paragraph, itemIndent, helpWidth).map((line, index) =>
            line && index === 0 ? `${indent}- ${line.slice(itemIndent.length)}` : line,
          ),
        )
      : formatHelpParagraph(paragraphs.join('\n'), indent, helpWidth);
    return (
      '\n' + [`  ${isReplMode() ? theme.help.sectionTitle(heading) : heading}`, ...body].join('\n')
    );
  });
}

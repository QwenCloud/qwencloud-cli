/**
 * Pure REPL helpers — extracted from repl.ts so they're testable without
 * standing up readline / process.stdin.
 *
 * The command tree (TOP_COMMANDS / SUBCOMMANDS / COMMAND_FLAGS / FLAG_VALUES)
 * is hand-maintained: it must stay in sync with src/commands/ on changes.
 */

import chalk from 'chalk';
import { didYouMean } from '../utils/strings.js';
import { USAGE_LOG_PERIODS, USAGE_PAYG_PAGE_SIZES } from '../utils/usage-query.js';
import {
  benefitCommandIndex,
  benefitCompletion,
  BENEFIT_CHILDREN,
  BENEFIT_FLAGS,
} from '../commands/benefit/metadata.js';

// ── Command tree ──────────────────────────────────────────────────────

export const TOP_COMMANDS = [
  'auth',
  'billing',
  'benefit',
  'clear',
  'chat',
  'completion',
  'config',
  'docs',
  'doctor',
  'help',
  'image',
  'models',
  'subscription',
  'support',
  'task',
  'update',
  'usage',
  'video',
  'audio',
  'version',
  'workspace',
];

export const SUBCOMMANDS: Record<string, string[]> = {
  ...BENEFIT_CHILDREN,
  auth: ['login', 'logout', 'status'],
  models: ['list', 'info', 'search'],
  chat: ['create'],
  image: ['generate'],
  video: ['generate'],
  audio: ['speech', 'transcribe'],
  task: ['get'],
  usage: ['summary', 'free-tier', 'payg', 'breakdown', 'logs'],
  billing: [
    'overview',
    'total-due',
    'payg-breakdown',
    'limit',
    'payment-method',
    'breakdown',
    'summary',
  ],
  docs: ['search', 'view'],
  subscription: ['status', 'orders', 'tokenplan'],
  'subscription tokenplan': ['list', 'status', 'seats', 'addons'],
  'subscription tokenplan addons': ['list'],
  'billing payment-method': ['bind', 'list'],
  support: ['list', 'view', 'create', 'close', 'reply', 'rate'],
  workspace: ['list', 'limit'],
  config: ['list', 'get', 'set', 'unset'],
  completion: ['install', 'generate'],
};

/** Available flags per "cmd subcmd". */
export const COMMAND_FLAGS: Record<string, string[]> = {
  ...BENEFIT_FLAGS,
  'models list': [
    '--input',
    '--output',
    '--all',
    '--free-tier',
    '--page',
    '--per-page',
    '--verbose',
    '--format',
  ],
  'models info': ['--model', '--format'],
  'models search': ['--page', '--per-page', '--all', '--format'],
  'chat create': [
    '--model',
    '--temperature',
    '--max-tokens',
    '--stream',
    '--thinking',
    '--no-thinking',
    '--image',
    '--video',
    '--request',
    '--api-key',
    '--format',
  ],
  'image generate': [
    '--model',
    '--size',
    '--n',
    '--image',
    '--out',
    '--response-format',
    '--request',
    '--no-wait',
    '--timeout',
    '--api-key',
    '--format',
  ],
  'video generate': [
    '--model',
    '--image',
    '--wait',
    '--no-wait',
    '--timeout',
    '--out',
    '--request',
    '--api-key',
    '--format',
  ],
  'audio speech': ['--model', '--voice', '--out', '--request', '--api-key', '--format'],
  'audio transcribe': [
    '--model',
    '--language',
    '--wait',
    '--no-wait',
    '--timeout',
    '--request',
    '--api-key',
    '--format',
  ],
  'task get': ['--api-key', '--format'],
  'usage summary': ['--from', '--to', '--period', '--format', '--workspace'],
  'usage breakdown': [
    '--workspace',
    '--model',
    '--granularity',
    '--from',
    '--to',
    '--period',
    '--days',
    '--format',
  ],
  'usage free-tier': ['--format'],
  'usage payg': [
    '--workspace',
    '--from',
    '--to',
    '--period',
    '--days',
    '--model',
    '--page',
    '--page-size',
    '--sort-field',
    '--sort-order',
    '--format',
  ],
  'usage logs': [
    '--workspace',
    '--from',
    '--to',
    '--period',
    '--model',
    '--status',
    '--request-id',
    '--page',
    '--page-size',
    '--format',
  ],
  'billing limit': ['--format'],
  'billing breakdown': [
    '--granularity',
    '--group-by',
    '--from',
    '--to',
    '--period',
    '--charge-type',
    '--top',
    '--format',
  ],
  'billing summary': ['--from', '--to', '--charge-type', '--format'],
  'billing overview': ['--from', '--to', '--charge-type', '--format'],
  'billing total-due': ['--format'],
  'billing payg-breakdown': [
    '--granularity',
    '--from',
    '--to',
    '--service',
    '--model',
    '--api-key-id',
    '--workspace-id',
    '--fee-type',
    '--list-filter-values',
    '--production-step',
    '--page',
    '--page-size',
    '--format',
  ],
  'billing payment-method': [],
  'billing payment-method bind': ['--format'],
  'billing payment-method list': ['--format'],
  'docs search': ['--limit', '--page', '--language', '--view', '--format'],
  'docs view': ['--format'],
  'subscription status': ['--plan', '--format'],
  'subscription orders': [
    '--from',
    '--to',
    '--type',
    '--order-id',
    '--payment-status',
    '--detail',
    '--page',
    '--page-size',
    '--format',
  ],
  'subscription tokenplan': [],
  'subscription tokenplan list': ['--edition', '--billing-cycle', '--include-models', '--format'],
  'subscription tokenplan status': ['--edition', '--format'],
  'subscription tokenplan seats': [
    '--seat-type',
    '--status',
    '--assignment',
    '--member-id',
    '--page',
    '--page-size',
    '--format',
  ],
  'subscription tokenplan addons': [],
  'subscription tokenplan addons list': [
    '--edition',
    '--status',
    '--addon-id',
    '--page',
    '--page-size',
    '--format',
  ],
  'support list': ['--page', '--page-size', '--format'],
  'support view': ['--format'],
  'support create': ['--list-categories', '--category-id', '--description', '--format'],
  'support close': ['--yes', '--format'],
  'support reply': ['--message', '--format'],
  'support rate': ['--rating', '--comment', '--format'],
  'workspace list': ['--format'],
  'workspace limit': ['--format'],
  'config list': ['--format'],
  'config get': ['--format'],
  'config set': ['--format'],
  'config unset': ['--format'],
  'auth login': ['--format'],
  'auth logout': ['--format'],
  'auth status': ['--format'],
  version: ['--check'],
  'completion install': ['--shell'],
  'completion generate': ['--shell'],
  doctor: ['--format'],
  update: [],
};

/** Universal flag injected into every command level. */
const HELP_FLAG = '--help';

/** Valid values per flag (for flags that take an enumerated argument). */
export const FLAG_VALUES: Record<string, string[]> = {
  '--format': ['table', 'json', 'text'],
  '--granularity': ['day', 'month', 'quarter'],
  '--period': ['today', 'yesterday', 'week', 'month', 'last-month', 'quarter', 'year'],
  '--shell': ['bash', 'zsh', 'fish'],
  '--input': ['text', 'image', 'audio', 'video'],
  '--output': ['text', 'image', 'audio', 'video'],
  '--charge-type': ['all', 'subscription', 'payg'],
  '--language': ['en', 'zh'],
  '--plan': ['token', 'coding'],
  '--source': ['official', 'custom'],
  '--status': ['0', '2xx', '4xx', '5xx'],
  '--type': ['purchase', 'renew', 'upgrade', 'refund'],
  '--edition': ['individual', 'team', 'all'],
  '--billing-cycle': ['monthly', 'quarterly', 'yearly'],
  '--seat-type': ['standard', 'pro', 'max'],
  '--assignment': ['assigned', 'unassigned'],
  '--payment-status': ['paid', 'unpaid', 'canceled'],
  '--response-format': ['url', 'b64'],
};

/** Per-command flag value overrides (takes precedence over FLAG_VALUES). */
export const COMMAND_FLAG_VALUES: Record<string, Record<string, string[]>> = {
  'usage payg': {
    '--period': ['1h', '3h', '6h', '24h', 'today', 'yesterday', 'week'],
    '--page-size': USAGE_PAYG_PAGE_SIZES,
    '--sort-field': ['callCount', 'callSuccessCount'],
    '--sort-order': ['asc', 'desc', 'none'],
  },
  'usage summary': {
    '--period': ['1h', '3h', '6h', '24h', 'today', 'yesterday', 'week'],
  },
  'usage breakdown': {
    '--period': ['1h', '3h', '6h', '24h', 'today', 'yesterday', 'week'],
    '--granularity': ['minute', 'hour', 'day'],
  },
  'subscription tokenplan seats': {
    '--status': ['active', 'expired', 'refunded', 'all'],
  },
  'billing payg-breakdown': {
    '--list-filter-values': ['service', 'model', 'api-key', 'production-step', 'fee-type'],
    '--granularity': ['day', 'month'],
  },
  'subscription tokenplan addons list': {
    '--edition': ['individual', 'team'],
    '--status': ['all'],
  },
  'billing breakdown': {
    '--group-by': ['model', 'api-key'],
    '--granularity': ['day', 'month'],
  },
  'usage logs': {
    '--period': USAGE_LOG_PERIODS,
  },
};

/** Resolve flag values with command-specific overrides. */
function getFlagValues(cmdKey: string, flag: string, tokens: string[] = []): string[] | undefined {
  if (cmdKey === 'subscription tokenplan addons list' && flag === '--status') {
    let edition: string | undefined;
    for (let index = 0; index < tokens.length; index++) {
      if (tokens[index] === '--edition') edition = tokens[index + 1];
      else if (tokens[index].startsWith('--edition=')) edition = tokens[index].slice(10);
    }
    return edition === 'team'
      ? ['active', 'expired', 'refunded', 'all']
      : edition === 'individual'
        ? ['active', 'all']
        : ['all'];
  }
  return COMMAND_FLAG_VALUES[cmdKey]?.[flag] ?? FLAG_VALUES[flag];
}

// ── Fuzzy helpers ─────────────────────────────────────────────────────

/** True if every character of query appears in order in target. */
export function isSubsequence(query: string, target: string): boolean {
  let qi = 0;
  for (let i = 0; i < target.length && qi < query.length; i++) {
    if (target[i] === query[qi]) qi++;
  }
  return qi === query.length;
}

/**
 * Filter candidates against a partial string.
 * Priority: prefix match → substring match → subsequence match.
 */
export function fuzzyFilter(candidates: string[], partial: string): string[] {
  if (!partial) return candidates;
  const q = partial.toLowerCase();
  const prefix = candidates.filter((c) => c.startsWith(q));
  if (prefix.length) return prefix;
  const sub = candidates.filter((c) => c.includes(q));
  if (sub.length) return sub;
  return candidates.filter((c) => isSubsequence(q, c));
}

// ── Tab completer ─────────────────────────────────────────────────────

function completeBenefitLine(line: string) {
  const tokens = line.trim().split(/\s+/);
  const endsWithSpace = /\s$/.test(line);
  const root = benefitCommandIndex(tokens);
  if (root >= 0 && (endsWithSpace || root < tokens.length - 1))
    return benefitCompletion(tokens, endsWithSpace);
}

/**
 * readline completer: returns [completions, substringToReplace].
 * Supports: top-level commands → subcommands → flag names → flag values.
 */
export function tabCompleter(line: string): [string[], string] {
  const benefit = completeBenefitLine(line);
  if (benefit) return [fuzzyFilter(benefit.candidates, benefit.partial), benefit.partial];
  const trimmed = line.trimStart();
  const endsWithSpace = /\s$/.test(line);
  const tokens = trimmed.trimEnd() ? trimmed.trimEnd().split(/\s+/) : [];
  if (!tokens.length) return [TOP_COMMANDS, ''];
  if (tokens.length === 1 && !endsWithSpace)
    return [fuzzyFilter(TOP_COMMANDS, tokens[0]), tokens[0]];
  if (!TOP_COMMANDS.includes(tokens[0])) return [[], ''];
  const partial = endsWithSpace ? '' : tokens[tokens.length - 1];
  const completeCount = tokens.length - (endsWithSpace ? 0 : 1);
  let key = tokens[0];
  let depth = 1;
  while (depth < completeCount && SUBCOMMANDS[key]?.includes(tokens[depth])) {
    key += ` ${tokens[depth]}`;
    depth += 1;
  }
  const ownFlags = COMMAND_FLAGS[key] ?? [];
  const subs = SUBCOMMANDS[key];
  if (subs && depth < completeCount && !tokens[depth].startsWith('--') && !ownFlags.length)
    return [[], partial];
  const previous = endsWithSpace ? tokens[tokens.length - 1] : tokens[tokens.length - 2];
  const values = getFlagValues(key, previous, tokens);
  // Match both camel-case sort keys without changing the spelling inserted by Tab.
  if (key === 'usage payg' && previous === '--sort-field' && values) {
    const query = partial.toLowerCase();
    return [values.filter((value) => isSubsequence(query, value.toLowerCase())), partial];
  }
  if (values) return [fuzzyFilter(values, partial), partial];
  const used = new Set(
    tokens.slice(depth, completeCount).filter((token) => token.startsWith('--')),
  );
  if (key === 'usage payg' || key === 'usage logs') used.delete('--model');
  if (key === 'usage logs') used.delete('--status');
  if (key === 'usage breakdown' && [...used].some((token) => token.startsWith('--model=')))
    used.add('--model');
  const candidates = [...(subs ?? []), ...ownFlags, HELP_FLAG].filter((flag) => !used.has(flag));
  return [fuzzyFilter(candidates, partial), partial];
}

// ── Ghost text ────────────────────────────────────────────────────────

/**
 * Return the suffix to show as ghost text given the current line.
 * Uses prefix-only matching to avoid false positives.
 * Returns '' when no clear single completion exists.
 */
export function getGhostSuffix(line: string): string {
  const benefit = completeBenefitLine(line);
  if (benefit) {
    if (!benefit.partial) return '';
    const candidates = benefit.candidates.filter((v) => v.startsWith(benefit.partial));
    if (candidates.length === 1) return candidates[0].slice(benefit.partial.length);
    return '';
  }
  const trimmed = line.trimStart();
  const tokens = trimmed ? trimmed.split(/\s+/) : [];
  const endsWithSpace = /\s$/.test(line);

  if (tokens.length === 0 || endsWithSpace) return '';

  const [candidates, partial] = tabCompleter(line);

  if (!partial) return '';

  const prefix = candidates.filter((c) => c.startsWith(partial));

  if (prefix.length === 1) {
    return prefix[0].slice(partial.length);
  }
  if (prefix.length > 1) {
    let lcp = prefix[0];
    for (const h of prefix.slice(1)) {
      let i = 0;
      while (i < lcp.length && i < h.length && lcp[i] === h[i]) i++;
      lcp = lcp.slice(0, i);
    }
    return lcp.slice(partial.length);
  }

  return '';
}

// ── Unknown-command message ───────────────────────────────────────────

/**
 * Build a "Unknown command … Did you mean: X?" message for the REPL.
 * Returns ANSI-colored text (chalk). Strip colors with chalk.level=0
 * or `s.replace(/\u001b\[[0-9;]*m/g, '')` in tests if needed.
 */
export function unknownCommandMsg(input: string): string {
  const tokens = input.trim().split(/\s+/);
  let suggestion: string | null = null;

  if (tokens.length === 1) {
    suggestion = didYouMean(tokens[0], TOP_COMMANDS);
  } else if (tokens.length >= 2) {
    const subs = SUBCOMMANDS[tokens[0]];
    if (subs) suggestion = didYouMean(tokens[1], subs);
  }

  const base = `  Unknown command: ${chalk.bold(input)}.`;
  if (suggestion) return `${base} Did you mean ${chalk.bold(suggestion)}?`;
  return `${base} Run ${chalk.dim('help')} for available commands.`;
}

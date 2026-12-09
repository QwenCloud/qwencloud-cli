import { QUOTA_FILTERS } from '../../types/benefit.js';

export const BENEFIT_CHILDREN: Record<string, string[]> = {
  benefit: ['free-tier', 'coupon'],
  'benefit free-tier': ['free-quota-only'],
  'benefit free-tier free-quota-only': ['status', 'set'],
};
export const BENEFIT_FLAGS: Record<string, string[]> = {
  'benefit free-tier': [
    '--model',
    '--models',
    '--status',
    '--page',
    '--page-size',
    '--all',
    '--format',
  ],
  'benefit free-tier free-quota-only status': [
    '--model',
    '--page',
    '--page-size',
    '--all',
    '--format',
  ],
  'benefit free-tier free-quota-only set': [
    '--model',
    '--models',
    '--all',
    '--confirm',
    '--format',
  ],
  'benefit coupon': ['--status', '--type', '--page', '--page-size', '--all', '--format'],
};
export const BENEFIT_VALUES: Record<string, Record<string, string[]>> = {
  'benefit free-tier': {
    '--status': [...QUOTA_FILTERS],
  },
  'benefit coupon': {
    '--status': ['active', 'fully-redeemed', 'expired', 'voided'],
    '--type': ['voucher', 'full-reduction', 'discount'],
  },
};
export const BENEFIT_FORMAT_VALUES = ['auto', 'table', 'text', 'json'];

function skipFormats(tokens: readonly string[], start: number): number {
  let i = start;
  while (i < tokens.length) {
    const token = tokens[i];
    if (token === '--format' && BENEFIT_FORMAT_VALUES.includes(tokens[i + 1])) i += 2;
    else if (token.startsWith('--format=') && BENEFIT_FORMAT_VALUES.includes(token.slice(9))) i++;
    else break;
  }
  return i;
}

export function benefitCommandIndex(tokens: readonly string[]): number {
  const i = skipFormats(tokens, 0);
  return tokens[i] === 'benefit' ? i : -1;
}

export function benefitCompletion(
  tokens: string[],
  endsWithSpace: boolean,
): { candidates: string[]; partial: string } {
  const rest = [...tokens];
  const partial = endsWithSpace ? '' : (rest.pop() ?? '');
  const previous = rest.at(-1) ?? '';
  const root = benefitCommandIndex(rest);
  let key = root < 0 ? '' : 'benefit';
  let cursor = root + 1;
  while (BENEFIT_CHILDREN[key]) {
    const child = skipFormats(rest, cursor);
    if (!BENEFIT_CHILDREN[key].includes(rest[child])) break;
    key += ` ${rest[child]}`;
    cursor = child + 1;
  }
  if (previous === '--format') return { candidates: BENEFIT_FORMAT_VALUES, partial };
  if (partial.startsWith('--format='))
    return { candidates: BENEFIT_FORMAT_VALUES.map((v) => `--format=${v}`), partial };
  if (BENEFIT_VALUES[key]?.[previous])
    return { candidates: BENEFIT_VALUES[key][previous], partial };
  const set = key.endsWith(' set');
  const quota = key === 'benefit free-tier';
  const args = rest.slice(cursor);
  if (set && !args.some((token) => token === 'on' || token === 'off'))
    return { candidates: ['on', 'off', '--help'], partial };
  if ((set || quota) && (previous === '--model' || previous === '--models'))
    return { candidates: [], partial };
  const used = new Set(
    args.filter((token) => token.startsWith('--')).map((token) => token.split('=')[0]),
  );
  const scopeFlags = ['--model', '--models', '--all'];
  const selectedScope = (set || quota) && scopeFlags.some((flag) => used.has(flag));
  const flags = (BENEFIT_FLAGS[key] ?? []).filter((flag) => {
    if ((set || quota) && flag === '--models') return !used.has('--model') && !used.has('--all');
    if (selectedScope && scopeFlags.includes(flag)) return false;
    return !used.has(flag);
  });
  return {
    candidates: [...(BENEFIT_CHILDREN[key] ?? []), ...flags, '--help'],
    partial,
  };
}

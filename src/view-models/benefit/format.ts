import { decimal } from '../../utils/benefit-values.js';

function shiftDecimal(value: string, power: number): string {
  const negative = value.startsWith('-');
  const [whole, fraction = ''] = value.replace(/^-/, '').split('.');
  const digits = whole.padStart(power + 1, '0') + fraction;
  const point = digits.length - fraction.length - power;
  const integer = digits.slice(0, point).replace(/^0+(?=\d)/, '');
  const remainder = digits.slice(point).replace(/0+$/, '');
  return `${negative ? '-' : ''}${integer}${remainder ? `.${remainder}` : ''}`;
}

export function formatBenefitAmount(value: string | null, unit: string | null): string {
  const amount = decimal(value);
  if (amount === null) return 'unknown';
  const digits = amount.replace(/^-/, '').split('.')[0].length;
  const power = digits > 9 ? 9 : digits > 6 ? 6 : digits > 3 ? 3 : 0;
  const suffix = power === 9 ? 'B' : power === 6 ? 'M' : power === 3 ? 'K' : '';
  return `${shiftDecimal(amount, power)}${suffix} ${unit ?? 'unknown'}`;
}

export function formatRemainingRate(remaining: string | null, total: string | null): string {
  const numerator = decimal(remaining),
    denominator = decimal(total);
  if (
    numerator === null ||
    denominator === null ||
    denominator.startsWith('-') ||
    denominator === '0'
  )
    return 'unknown';
  const scale = Math.max(
    numerator.split('.')[1]?.length ?? 0,
    denominator.split('.')[1]?.length ?? 0,
  );
  const scaled = (value: string): bigint => {
    const [whole, fraction = ''] = value.replace(/^-/, '').split('.');
    const result = BigInt(whole + fraction.padEnd(scale, '0'));
    return value.startsWith('-') ? -result : result;
  };
  const ratio = scaled(numerator) * 10000n,
    divisor = scaled(denominator);
  const rounded = ((ratio < 0n ? -ratio : ratio) + divisor / 2n) / divisor;
  return `${shiftDecimal(`${ratio < 0n && rounded !== 0n ? '-' : ''}${rounded}`, 2)}%`;
}

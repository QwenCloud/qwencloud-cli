interface DecimalParts {
  value: bigint;
  scale: number;
}

function parts(value: unknown): DecimalParts | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  if (
    typeof value === 'number' &&
    (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER)
  )
    return null;
  const match = /^([+-]?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(String(value).trim());
  if (!match) return null;
  const exponent = Number(match[4] ?? 0);
  if (
    !Number.isSafeInteger(exponent) ||
    Math.abs(exponent) > 100 ||
    match[2].length + (match[3]?.length ?? 0) > 200
  )
    return null;
  let scale = (match[3]?.length ?? 0) - exponent;
  let coefficient = BigInt(`${match[1] === '-' ? '-' : ''}${match[2]}${match[3] ?? ''}`);
  if (scale < 0) {
    coefficient *= 10n ** BigInt(-scale);
    scale = 0;
  }
  return { value: coefficient, scale };
}

function stringify(value: bigint, scale: number): string {
  const sign = value < 0n ? '-' : '';
  let digits = (value < 0n ? -value : value).toString().padStart(scale + 1, '0');
  if (scale)
    digits = `${digits.slice(0, -scale)}.${digits.slice(-scale)}`
      .replace(/0+$/, '')
      .replace(/\.$/, '');
  return value === 0n ? '0' : sign + digits;
}

export function decimal(value: unknown): string | null {
  const parsed = parts(value);
  return parsed ? stringify(parsed.value, parsed.scale) : null;
}

export function couponAmountText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() && !Number.isFinite(Number(value))
    ? value
    : null;
}

export function addDecimals(values: (string | null)[]): string | null {
  const parsed = values.map(parts);
  if (parsed.some((p) => p === null)) return null;
  const scale = Math.max(0, ...parsed.map((p) => p!.scale));
  return stringify(
    parsed.reduce((sum, p) => sum + p!.value * 10n ** BigInt(scale - p!.scale), 0n),
    scale,
  );
}

export function subtractDecimals(a: string | null, b: string | null): string | null {
  const right = parts(b);
  return right ? addDecimals([a, stringify(-right.value, right.scale)]) : null;
}

export function multiplyDecimals(a: string | null, b: string | null): string | null {
  const left = parts(a),
    right = parts(b);
  return left && right ? stringify(left.value * right.value, left.scale + right.scale) : null;
}

export function divideDecimals(a: string | null, b: string | null): string | null {
  const left = parts(a),
    right = parts(b);
  if (!left || !right || right.value === 0n) return null;
  let numerator = left.value * 10n ** BigInt(right.scale),
    denominator = right.value * 10n ** BigInt(left.scale);
  if (denominator < 0n) {
    numerator = -numerator;
    denominator = -denominator;
  }
  let divisor = numerator < 0n ? -numerator : numerator,
    remainderBase = denominator;
  while (remainderBase !== 0n) {
    const remainder = divisor % remainderBase;
    divisor = remainderBase;
    remainderBase = remainder;
  }
  numerator /= divisor;
  denominator /= divisor;
  let twos = 0,
    fives = 0;
  while (denominator % 2n === 0n) {
    denominator /= 2n;
    twos++;
  }
  while (denominator % 5n === 0n) {
    denominator /= 5n;
    fives++;
  }
  // A recurring quotient cannot be represented as an exact decimal field.
  if (denominator !== 1n) return null;
  const scale = Math.max(twos, fives);
  return stringify(numerator * 2n ** BigInt(scale - twos) * 5n ** BigInt(scale - fives), scale);
}

export function compareDecimals(a: string | null, b: string | null): number | null {
  const left = parts(a),
    right = parts(b);
  if (!left || !right) return null;
  const scale = Math.max(left.scale, right.scale);
  const diff =
    left.value * 10n ** BigInt(scale - left.scale) -
    right.value * 10n ** BigInt(scale - right.scale);
  return diff === 0n ? 0 : diff > 0n ? 1 : -1;
}

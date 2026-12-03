function decoded(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function orderLineValues(value: unknown): unknown {
  const parsed = decoded(value);
  const fields = record(parsed);
  if (!fields) return parsed;
  const singleLine = [
    'InstanceId',
    'InstanceIds',
    'ProductPurchases',
    'InstanceComponents',
    'FeaturesMap',
    'NeedHidePriceAndButton',
  ].some((field) => Object.hasOwn(fields, field));
  return singleLine ? fields : Object.values(fields);
}

export function isOrderPriceHidden(value: unknown): boolean {
  const parsed = decoded(value);
  if (Array.isArray(parsed)) return parsed.some(isOrderPriceHidden);
  const fields = record(parsed);
  if (!fields) return false;
  return (
    Boolean(fields.NeedHidePriceAndButton) ||
    ['Items', 'OrderLines', 'ProductPurchases'].some((key) =>
      isOrderPriceHidden(key === 'OrderLines' ? orderLineValues(fields[key]) : fields[key]),
    )
  );
}

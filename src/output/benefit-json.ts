export function publicBenefitResult(value: unknown, hideUnresolved = true): unknown {
  if (Array.isArray(value)) return value.map((item) => publicBenefitResult(item, hideUnresolved));
  if (value === null || typeof value !== 'object') return value;

  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== 'templateCode' && key !== 'TemplateCode' && key !== 'Template')
      .map(([key, field]) => {
        const exposed =
          hideUnresolved && key === 'diagnostics' && Array.isArray(field)
            ? field.filter((item: { code?: string } | null) => item?.code !== 'MODEL_UNRESOLVED')
            : field;
        return [key, publicBenefitResult(exposed, hideUnresolved)];
      }),
  );
}

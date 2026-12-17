export function length(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const units: Record<string, number> = { px: 1, pt: 96 / 72, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, pc: 16 };
  const unit = value.slice(-2); const scale = units[unit];
  const number = Number(scale === undefined ? value : value.slice(0, -2));
  if (!Number.isFinite(number)) throw new SyntaxError(`Unsupported SVG length ${value}`);
  return number * (scale ?? 1);
}


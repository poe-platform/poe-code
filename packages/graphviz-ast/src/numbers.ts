/** Reject arithmetic overflow before it reaches geometry or output. */
export function finite(value: number): number {
  if (!Number.isFinite(value)) throw new RangeError("DOT geometry must be finite");
  return value;
}

export function formatNumber(value: number): string {
  finite(value);
  // Large doubles have no fractional precision and must not be scaled to round them.
  return String(
    Math.abs(value) >= Number.MAX_VALUE / 1000 ? value : Math.round(value * 1000) / 1000
  );
}

/** Explicit left stops are measured in points from the text area's left margin. */
export function addDocxTabStop(stops: number[], alignment: string | undefined, position: string | undefined): void {
  if (alignment !== "left") return;
  if (stops.length >= 64) throw new Error("Unsupported DOCX tab stops: more than 64 stops");
  const value = position?.trim(), digits = value?.startsWith("-") ? value.slice(1) : value;
  if (!digits || digits.length > 64 || [...digits].some(char => char < "0" || char > "9") || !Number.isSafeInteger(Number(value)))
    throw new Error("Invalid DOCX tab stops");
  stops.push(Number(value) / 20);
}

export function nextDocxTab(stops: readonly number[], position: number, right: number): number {
  let next = Infinity;
  for (const stop of stops) if (stop > position + 0.001) next = Math.min(next, stop);
  // After the last explicit stop, Word continues on its default half-inch grid.
  if (next === Infinity) next = (Math.floor((position + 0.001) / 36) + 1) * 36;
  return Math.min(next, right);
}

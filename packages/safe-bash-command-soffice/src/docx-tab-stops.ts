export const docxTabAlignments = ["left", "right", "center", "decimal"] as const;
export interface DocxTabStop { position: number; alignment: typeof docxTabAlignments[number]; leader?: "dot" | "underscore" | undefined }

/** Explicit stops are measured in points from the text area's left margin. */
export function addDocxTabStop(stops: DocxTabStop[], alignment: string | undefined, position: string | undefined, leader?: string): void {
  if (alignment !== "left" && alignment !== "right" && alignment !== "center" && alignment !== "decimal") return;
  if (stops.length >= 64) throw new Error("Unsupported DOCX tab stops: more than 64 stops");
  const value = position?.trim(), digits = value?.startsWith("-") ? value.slice(1) : value;
  if (!digits || digits.length > 64 || [...digits].some(char => char < "0" || char > "9") || !Number.isSafeInteger(Number(value)))
    throw new Error("Invalid DOCX tab stops");
  stops.push({position: Number(value) / 20, alignment, leader: leader === "dot" ? "dot" : undefined});
}

export function nextDocxTab(stops: readonly DocxTabStop[], position: number, right: number, width = 0, decimal = width): number {
  let next = Infinity, alignment: DocxTabStop["alignment"] = "left";
  for (const stop of stops) if (stop.position > position + 0.001 && stop.position < next) {
    next = stop.position; alignment = stop.alignment;
  }
  // After the last explicit stop, Word continues on its default half-inch grid.
  if (next === Infinity) next = (Math.floor((position + 0.001) / 36) + 1) * 36;
  const offset = alignment === "right" ? width : alignment === "center" ? width / 2 : alignment === "decimal" ? decimal : 0;
  // A wide span must never backtrack over preceding text or leave the text area.
  return Math.min(right, Math.max(0, position, Math.min(next, right) - offset));
}

/** Fill the selected stop's gap with whole glyphs, without moving its anchor. */
export function docxTabLeader(stops: readonly DocxTabStop[], position: number, end: number, dotWidth: number): string {
  let next: DocxTabStop | undefined;
  for (const stop of stops) if (stop.position > position + 0.001 && (!next || stop.position < next.position)) next = stop;
  return (next?.alignment === "left" || next?.alignment === "right" || next?.alignment === "center") && next.leader === "dot"
    ? ".".repeat(Math.max(0, Math.floor((end - position) / dotWidth))) : "";
}

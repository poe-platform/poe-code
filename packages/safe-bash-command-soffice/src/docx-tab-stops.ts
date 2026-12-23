export const docxTabAlignments = ["left", "right", "center", "decimal"] as const;
export interface DocxTabStop { position: number; alignment: typeof docxTabAlignments[number]; leader?: "dot" | "underscore" | "hyphen" | "middleDot" | undefined; leaderCharacter?: string; decimalCharacter?: string; automaticInterval?: number }

/** Explicit stops are measured in points from the text area's left margin. */
export function addDocxTabStop(stops: DocxTabStop[], alignment: string | undefined, position: string | undefined, leader?: string): void {
  if (alignment !== "left" && alignment !== "right" && alignment !== "center" && alignment !== "decimal") return;
  if (stops.length >= 64) throw new Error("Unsupported DOCX tab stops: more than 64 stops");
  const value = position?.trim(), digits = value?.startsWith("-") ? value.slice(1) : value;
  if (!digits || digits.length > 64 || [...digits].some(char => char < "0" || char > "9") || !Number.isSafeInteger(Number(value)))
    throw new Error("Invalid DOCX tab stops");
  stops.push({position: Number(value) / 20, alignment, leader: leader === "dot" || leader === "hyphen" || leader === "middleDot" ? leader : leader === "underscore" || leader === "heavy" ? "underscore" : undefined});
}

export function nextDocxTab(stops: readonly DocxTabStop[], position: number, right: number, width = 0, decimal = width, interval = 36, wordBody = false, alignTabStopPosition = true): number {
  let cursor = position, next = Infinity, alignment: DocxTabStop["alignment"] = "left", automaticInterval = 0;
  for (const stop of stops) {
    // Raw glyph advances can finish just below a rounded right stop. Treat that
    // stop as reached, including when continuing on the document default grid.
    if (wordBody && stop.alignment === "right" && stop.position === Math.round(position * 20) / 20) cursor = stop.position;
    if (stop.position > cursor + 0.001 && stop.position < next) {
      next = stop.position; alignment = stop.alignment; automaticInterval = stop.automaticInterval ?? 0;
    }
  }
  // After the last explicit stop, continue on the document default grid.
  if (next === Infinity) next = (Math.floor((cursor + 0.001) / interval) + 1) * interval;
  // Writer applies its 50-twip minimum only after stored ODT stops run out.
  // Advance once on the paragraph's own grid, preserving first/authored stops.
  if (!alignTabStopPosition && automaticInterval && Math.round(next * 20) - Math.round(cursor * 20) <= 50) next += automaticInterval;
  // Writer subtracts a whole-twip following portion width for Word body tabs.
  // Center tabs halve that integer width; shared hosts and decimal tabs keep
  // their existing metrics.
  const offset = alignment === "right" ? wordBody ? Math.round(width * 20) / 20 : width : alignment === "center" ? wordBody ? Math.trunc(Math.round(width * 20) / 2) / 20 : width / 2 : alignment === "decimal" ? decimal : 0;
  // A wide span must never backtrack over preceding text or leave the text area.
  return Math.min(right, Math.max(0, position, Math.min(next, right) - offset));
}

/** Fill the selected stop's gap with whole glyphs, without moving its anchor. */
export function docxTabLeader(stops: readonly DocxTabStop[], position: number, end: number, glyphWidth: (character: string) => number): string {
  let next: DocxTabStop | undefined;
  for (const stop of stops) if (stop.position > position + 0.001 && (!next || stop.position < next.position)) next = stop;
  const character = next?.leaderCharacter ?? (next?.leader === "dot" ? "." : next?.leader === "hyphen" ? "-" : next?.leader === "middleDot" ? "·" : next?.leader === "underscore" ? "_" : "");
  if (!character) return "";
  const width = glyphWidth(character);
  // Writer's GetTextSize reads rounded logical advances from KernArray (twips),
  // then SwTabPortion::Paint divides its integer width by that glyph width.
  // Whole-twip division also preserves exact monospace fills after subtraction.
  const count = Math.round((end - position) * 20) / Math.max(1, Math.round(width * 20));
  // Underscores overlap slightly so their ink covers the entire tab portion.
  return character.repeat(Math.max(0, Math.floor(count) + (character === "_" && end > position ? 1 : 0)));
}

/** Writer stretches between glyph origins without scaling the last glyph. */
export function docxTabLeaderSpacing(count: number, gap: number, size: number, glyphWidth: number, lastWidth: number): number {
  if (count < 2) return 0;
  // The portion has whole-twip width; ignore floating-point error at a twip boundary.
  const advance = (Math.trunc(gap * 20 + 1e-7) / 20 - lastWidth) / (count - 1);
  // Writer's PDF adjustment truncates after adding half an em/1000, even for expansion.
  return -Math.trunc((glyphWidth - advance) * 1000 / size + 0.5) * size / 1000;
}

/** SwTabPortion paints whole blanks in the numbering font, then stretches them. */
export function docxNumberingTabUnderlineWidth(gap: number, space: number): number {
  const twips = Math.round(gap * 20), blank = Math.round(space * 20);
  if (blank <= 0 || twips < blank) return 0;
  // GenericSalLayout::Justify leaves the last glyph unchanged. A single blank
  // therefore retains its natural width; two or more reach the tab stop.
  // PDFWriter truncates the resulting layout width to its 720dpi device grid.
  return twips < blank * 2 ? Math.trunc(Math.round(space * 120) / 12) / 10 : Math.trunc(twips / 2) / 10;
}

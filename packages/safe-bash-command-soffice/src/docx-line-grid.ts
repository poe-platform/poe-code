import type {DocxPageSize} from "./docx-page-size.js";
import type {DocxLineSpacing} from "./docx-line-spacing.js";

/** Writer imports the pitch and section dimensions through integer 1/100mm. */
export function docxLineGrid(type: string | undefined, pitch: string | undefined, page: DocxPageSize, charSpace?: string, asianSize = 12): DocxPageSize["lineGrid"] {
  if (type !== "lines" && type !== "linesAndChars" && type !== "snapToChars") return undefined;
  const value = pitch?.trim();
  if (!value || value.length > 64 || [...value].some(char => char < "0" || char > "9") || !Number.isSafeInteger(Number(value)))
    throw new Error("Invalid DOCX line grid pitch");
  const mm100 = Math.round(Number(value) * 127 / 72);
  if (mm100 < 1 || mm100 > 31680) throw new Error("Invalid DOCX line grid pitch");
  const body = Math.round(page.height * 2540 / 72) - Math.round((page.margins?.top ?? 72) * 2540 / 72) - Math.round((page.margins?.bottom ?? 72) * 2540 / 72);
  const lines = Math.floor(body / mm100), twips = Math.round(mm100 * 72 / 127);
  if (lines < 1 || lines > 32767 || twips < 1) throw new Error("Invalid DOCX line grid height");
  const grid: NonNullable<DocxPageSize["lineGrid"]> = {pitch: twips / 20, lines};
  if (type !== "lines" && charSpace !== undefined) {
    const value = charSpace.trim(), digits = value.startsWith("-") || value.startsWith("+") ? value.slice(1) : value;
    const space = Number(value);
    if (!digits || value.length > 64 || [...digits].some(char => char < "0" || char > "9") || !Number.isInteger(space) || space < -2147483648 || space > 2147483647)
      throw new Error("Invalid DOCX character grid spacing");
    // Word's signed 20.12 value converts each component through MM100.
    if (space) {
      const mm100 = Math.round(asianSize * 2540 / 72) + Math.round((space >> 12) * 2540 / 72)
        + Math.round(Math.trunc((space & 4095) * 20 / 4095) * 127 / 72);
      const width = Math.round(mm100 * 72 / 127);
      if (width < 1 || width > 65535) throw new Error("Invalid DOCX character grid width");
      grid.character = {width: width / 20, snap: type === "snapToChars"};
    }
  }
  return grid;
}

/** Center the fitted grid in the body without moving headers or page margins. */
export function docxGridBody(layout: {left: number; contentWidth: number; top: number; bottom: number; baselineInset: number}, grid: DocxPageSize["lineGrid"]): void {
  if (!grid) return;
  const body = Math.round((layout.top + layout.baselineInset - layout.bottom) * 20), pitch = Math.round(grid.pitch * 20);
  const height = Math.min(Math.floor(body / pitch), grid.lines) * pitch;
  const inset = Math.floor((body - height) / 2);
  layout.top -= inset / 20;
  layout.bottom += (body - height - inset) / 20;
  if (grid.character) {
    const body = Math.round(layout.contentWidth * 20), step = Math.round(grid.character.width * 20);
    const width = Math.floor(body / step) * step;
    if (!width) throw new Error("Character grid leaves no usable body width");
    layout.left += Math.floor((body - width) / 2) / 20;
    layout.contentWidth = width / 20;
  }
}

/** Round the natural font box to whole grid lines; fixed spacing is ignored. */
export function docxGridLine(natural: number, ascent: number, grid: NonNullable<DocxPageSize["lineGrid"]>, spacing: DocxLineSpacing | undefined, firstLine: boolean) {
  const twips = Math.round(natural * 20), step = Math.round(grid.pitch * 20), height = Math.ceil(twips / step) * step;
  const percent = firstLine || spacing?.rule !== "auto" ? 100 : Math.max(100, Math.trunc(spacing.line * 100 / 240));
  return {height: height / 20, ascent: ascent + Math.trunc((height - twips + Math.round((grid.ruby ?? 0) * 20)) / 2) / 20, advance: Math.trunc(height * percent / 100) / 20};
}

import { measureStandard14TextWidth } from "@poe-code/pdf-ast";

/** Ordinary section columns; layout checks the available width. */
export function docxColumnGap(num: string | undefined, equal: string | undefined, separator: string | undefined, space: string | undefined, explicit: boolean): number | undefined {
  const count = num === undefined ? 1 : Number(num);
  if (!Number.isSafeInteger(count) || count < 1 || num !== undefined && (!num || [...num].some(c => c < "0" || c > "9")) ||
      equal !== undefined && !["0", "false", "off", "1", "true", "on"].includes(equal) ||
      explicit !== ["0", "false", "off"].includes(equal ?? "") ||
      separator !== undefined && !["0", "false", "off", "1", "true", "on"].includes(separator))
    throw new Error("Unsupported DOCX columns: expected a positive integer count and valid properties");
  if (count === 1 && !explicit) return undefined;
  const gap = space === undefined ? 36 : Number(space) / 20;
  if (!Number.isFinite(gap) || gap < 0 || space !== undefined && (!space || [...space].some(c => c < "0" || c > "9")))
    throw new Error("Invalid DOCX column gap");
  return gap;
}

export function docxExplicitColumn(width: string | undefined, space: string | undefined): {width: number; gap: number} {
  const valid = (value: string) => value.length > 0 && [...value].every(c => c >= "0" && c <= "9");
  if (width === undefined || !valid(width) || !Number.isSafeInteger(Number(width)) || Number(width) < 360 ||
      space !== undefined && (!valid(space) || !Number.isSafeInteger(Number(space))))
    throw new Error("Invalid DOCX explicit column width or gap");
  return {width: Number(width) / 20, gap: Number(space ?? 0) / 20};
}

/** Writer truncates automatic inner widths to whole twips; the final frame
 * receives the remainder so wrapping and positioning share physical widths. */
export function docxAutomaticColumnFrames(count: number, gap: number, availableWidth: number) {
  const available = Math.round(availableWidth * 20), gutter = Math.round(gap * 20);
  const inner = Math.floor((available - (count - 1) * gutter) / count);
  return Array.from({length: count}, (_, index) => {
    const left = index * (inner + gutter);
    return {left: left / 20, width: (index + 1 === count ? available - left : inner) / 20, marginLeft: index ? gutter / 40 : 0};
  });
}

/** Writer imports explicit widths in mm100, normalizes frames to 65535,
 * then allocates integer twips. The final frame owns both remainders. */
export function docxColumnFrames(columns: {width: number; gap: number}[], availableWidth: number) {
  const measured = columns.map(column => ({width: Math.round(column.width * 2540 / 72), gap: Math.round(column.gap * 2540 / 72)}));
  const total = measured.reduce((sum, column, index) => sum + column.width + (index + 1 < columns.length ? column.gap : 0), 0);
  const available = Math.round(availableWidth * 20);
  let remaining = 65535, position = 0;
  return measured.map((column, index) => {
    const left = index ? Math.floor(measured[index - 1]!.gap / 2) : 0;
    const right = index + 1 < columns.length ? Math.floor(column.gap / 2) : 0;
    const weight = index + 1 === columns.length ? remaining : Math.floor((column.width + left + right) * (65535 / total));
    remaining -= weight;
    const frame = index + 1 === columns.length ? available - position : Math.floor(weight * available / 65535);
    const marginLeft = Math.round(left * 72 / 127), marginRight = Math.round(right * 72 / 127);
    const result = {left: (position + marginLeft) / 20, width: (frame - marginLeft - marginRight) / 20, marginLeft: marginLeft / 20};
    position += frame;
    return result;
  });
}

export function validateDocxColumnElement(name: string, value?: string): void {
  if (["tblpPr", "drawing", "pict", "object", "framePr"].includes(name) ||
      name === "bidi" && !["0", "false", "off"].includes(value ?? "") ||
      name === "textDirection" && value !== "lrTb" || name === "vAlign" && value !== "top" ||
      name === "type" && value !== "nextPage" && value !== "continuous")
    throw new Error(`Unsupported DOCX columns: ${name}`);
}

/** Conservative font advances keep regular, bold and italic runs inside the column.
 * Integer thousandths also fit the retained renderer's word accounting table. */
export function docxColumnTextWidth(text: string, heading: boolean): number {
  const size = heading ? 18 : 11;
  let width = 0;
  for (const char of text) width += Math.ceil(Math.max(
    measureStandard14TextWidth(char, "Helvetica", size),
    measureStandard14TextWidth(char, "Helvetica-Bold", size)
  ) * 1000);
  return width;
}

export function wrapDocxColumnText(text: string, width: number, heading: boolean): string[] {
  const maximum = Math.floor(width * 1000), space = docxColumnTextWidth(" ", heading);
  const lines: string[] = [];
  let line = "", units = 0, word = "", wordWidth = 0;
  const finishWord = () => {
    if (!word) return;
    if (line && units + space + wordWidth > maximum) { lines.push(line); line = ""; units = 0; }
    units += (line ? space : 0) + wordWidth;
    line += (line ? " " : "") + word; word = ""; wordWidth = 0;
  };
  for (const char of text) {
    if (!char.trim()) { finishWord(); continue; }
    const next = docxColumnTextWidth(char, heading);
    if (wordWidth + next > maximum && word) { finishWord(); lines.push(line); line = ""; units = 0; }
    word += char; wordWidth += next;
  }
  finishWord(); lines.push(line);
  return lines;
}

/** Column support is limited to inline raster pictures, not floating shapes. */
export function validateDocxColumnImageElement(name: string): void {
  if (!["inline", "extent", "effectExtent", "docPr", "cNvGraphicFramePr", "graphicFrameLocks",
    "graphic", "graphicData", "pic", "nvPicPr", "cNvPr", "cNvPicPr", "picLocks", "blipFill",
    "blip", "stretch", "fillRect", "srcRect", "spPr", "xfrm", "off", "ext", "prstGeom", "avLst"].includes(name))
    throw new Error(`Unsupported DOCX columns: picture ${name}`);
}

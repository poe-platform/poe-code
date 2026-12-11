import { measureStandard14TextWidth } from "@poe-code/pdf-ast";

/** Only ordinary, equal-width two-column sections are supported. */
export function docxColumnGap(num: string | undefined, equal: string | undefined, separator: string | undefined, space: string | undefined, explicit: boolean): number | undefined {
  const count = num === undefined ? 1 : Number(num);
  if (![1, 2].includes(count) || num !== undefined && (!num || [...num].some(c => c < "0" || c > "9")) ||
      equal !== undefined && !["1", "true", "on"].includes(equal) || explicit ||
      separator !== undefined && !["0", "false", "off"].includes(separator))
    throw new Error("Unsupported DOCX columns: expected one or two equal-width columns without a separator");
  if (count === 1) return undefined;
  const gap = space === undefined ? 36 : Number(space) / 20;
  if (!Number.isFinite(gap) || gap < 0 || space !== undefined && (!space || [...space].some(c => c < "0" || c > "9")))
    throw new Error("Invalid DOCX column gap");
  return gap;
}

export function validateDocxColumnElement(name: string, value?: string): void {
  if (["tbl", "drawing", "pict", "object", "footnoteReference", "endnoteReference", "framePr"].includes(name) ||
      ["bidi", "rtlGutter"].includes(name) && !["0", "false", "off"].includes(value ?? "") ||
      name === "textDirection" && value !== "lrTb" || name === "vAlign" && value !== "top" ||
      name === "type" && value !== "nextPage" || name === "br" && value === "column")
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

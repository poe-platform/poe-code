import {docxRunColor} from "./docx-color.js";

// LibreOffice CellColorHandler.cxx, revision d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1.
// OOXML percentage names use 1000-point weights; 12/37/62/87 denote eighths.
const percentages = new Map([
  ["pct5", 50], ["pct10", 100], ["pct12", 125], ["pct15", 150], ["pct20", 200],
  ["pct25", 250], ["pct30", 300], ["pct35", 350], ["pct37", 375], ["pct40", 400],
  ["pct45", 450], ["pct50", 500], ["pct55", 550], ["pct60", 600], ["pct62", 625],
  ["pct65", 650], ["pct70", 700], ["pct75", 750], ["pct80", 800], ["pct85", 850],
  ["pct87", 875], ["pct90", 900], ["pct95", 950]
]);

// LibreOffice renders these run patterns as a solid 333/1000 foreground blend.
const hatches = new Set([
  "horzStripe", "vertStripe", "reverseDiagStripe", "diagStripe", "horzCross", "diagCross",
  "thinHorzStripe", "thinVertStripe", "thinReverseDiagStripe", "thinDiagStripe", "thinHorzCross", "thinDiagCross"
]);

/** Clear uses the background, solid the foreground, and supported patterns blend both. */
export function docxShading(value: string | undefined, fill: string | undefined, color: string | undefined, themed: boolean, scope: "cell" | "paragraph" | "run", inherited?: string, tableFill?: string): string | undefined {
  const weight = scope === "paragraph" ? undefined
    : percentages.get(value ?? "") ?? (scope === "run" && hatches.has(value ?? "") ? 333 : undefined);
  if (scope === "run" && weight === undefined) {
    if (value !== undefined && !["clear", "solid", "nil"].includes(value)) return undefined;
    const paint = (value === "solid" ? color : fill) ?? "auto";
    return value !== "solid" && paint === "auto" ? undefined : docxRunColor(paint, false);
  }
  // Cell nil has no pattern, but an explicit RGB background still paints like clear.
  if (value === "nil") {
    if (scope === "cell" && !themed && fill !== undefined && fill !== "auto") value = "clear";
    // Foreground alone cannot paint a background when there is no pattern.
    else return scope === "cell" && fill === undefined && !themed ? inherited : undefined;
  }
  // Clear cell fills already contain the resolved theme RGB; do not tint/shade it again.
  const cachedFill = scope === "cell" && (value === undefined || value === "clear") && fill !== undefined && fill !== "auto";
  if (themed && !cachedFill || value !== undefined && value !== "clear" && value !== "solid" && weight === undefined)
    throw new Error(`Unsupported DOCX ${scope} shading: theme colors or patterns`);
  if (weight !== undefined) {
    // CellColorHandler defaults omitted channels to white, but explicit foreground auto to black.
    const foreground = color === "auto" ? "000000" : color ?? "FFFFFF";
    const background = fill === undefined || fill === "auto" ? "FFFFFF" : fill;
    for (const paint of [foreground, background])
      if (paint.length !== 6 || !Array.from(paint).every(char => "0123456789abcdefABCDEF".includes(char)))
        throw new Error(`Unsupported DOCX ${scope} shading: expected six-digit RGB or auto`);
    return [0, 2, 4].map(offset => Math.floor((parseInt(foreground.slice(offset, offset + 2), 16) * weight
      + parseInt(background.slice(offset, offset + 2), 16) * (1000 - weight)) / 1000).toString(16).padStart(2, "0")).join("");
  }
  const paint = value === "solid" ? color : fill;
  // Explicit auto clears the cell layer, revealing only the table backdrop.
  if (scope === "cell" && value !== "solid" && paint === "auto") return tableFill;
  if (paint === undefined || paint === "auto") return undefined;
  if (paint.length !== 6 || !Array.from(paint).every(char => "0123456789abcdefABCDEF".includes(char)))
    throw new Error(`Unsupported DOCX ${scope} shading: expected six-digit RGB or auto`);
  return paint;
}

/** LibreOffice automatic foreground switches at perceived luminance 156. */
export function docxCellTextColor(fill: string | undefined): string | undefined {
  if (fill === undefined) return undefined;
  const rgb = parseInt(fill, 16);
  return (((rgb >> 16) * 76 + (rgb >> 8 & 255) * 151 + (rgb & 255) * 29) >> 8) <= 156 ? "FFFFFF" : undefined;
}

import type { ImportedValue, Workbook } from "@poe-code/spreadsheet-engine";
import { metadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { themeColors } from "@poe-code/spreadsheet-format-xlsx/xlsx-styles";

/** Resolve DrawingML solid paints using the workbook's retained OOXML theme. */
export function chartColor(fill: ImportedValue | undefined, book: Workbook, tick: () => void): string | undefined {
  if (!fill) return undefined;
  const source = metadataNode(fill)?.children[0];
  if (!source) return undefined;
  let value = source.attributes[source.name === "sysClr" ? "lastClr" : "val"];
  if (source.name === "schemeClr") {
    const slot = ({ bg1: "lt1", tx1: "dk1", bg2: "lt2", tx2: "dk2" } as Record<string, string>)[value ?? ""] ?? value;
    const index = ["lt1", "dk1", "lt2", "dk2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink"].indexOf(slot ?? "");
    if (index < 0) throw new Error("Unsupported Calc chart theme color");
    value = themeColors(metadataNode(book.unsupportedRecords?.find(record => record.kind === "theme")?.data))[index];
  } else if (!["srgbClr", "sysClr"].includes(source.name)) throw new Error("Unsupported Calc chart color");
  if (!value || value.length !== 6 || !Array.from(value).every(c => "0123456789abcdefABCDEF".includes(c))) throw new Error("Invalid Calc chart color");
  let channels = [0, 2, 4].map(i => Number.parseInt(value.slice(i, i + 2), 16) / 255);
  const clamp = (n: number) => Math.min(1, Math.max(0, n));
  for (const transform of source.children) {
    tick();
    const amount = Number(transform.attributes.val) / 100000;
    if (!Number.isFinite(amount)) throw new Error("Invalid Calc chart color transform");
    if (["lumMod", "lumOff", "satMod"].includes(transform.name)) {
      const low = Math.min(...channels), high = Math.max(...channels), light = (low + high) / 2, delta = high - low;
      const next = clamp(transform.name === "lumMod" ? light * amount : transform.name === "lumOff" ? light + amount : light);
      const saturation = delta === 0 ? 0 : delta / (1 - Math.abs(2 * light - 1));
      const chroma = (1 - Math.abs(2 * next - 1)) * clamp(saturation * (transform.name === "satMod" ? amount : 1));
      channels = channels.map(c => delta === 0 ? next : (c - light) * chroma / delta + next);
    } else if (transform.name === "tint" || transform.name === "shade") {
      // DrawingML tint/shade operate in linear scRGB, as in the drawing renderer.
      channels = channels.map(c => {
        const linear = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        const result = clamp(linear * amount + (transform.name === "tint" ? 1 - amount : 0));
        return result <= 0.0031308 ? result * 12.92 : 1.055 * result ** (1 / 2.4) - 0.055;
      });
    } else if (transform.name !== "alpha" || amount !== 1) throw new Error("Unsupported Calc chart color transform");
  }
  return channels.map(c => Math.round(clamp(c) * 255).toString(16).padStart(2, "0")).join("");
}

/** Built-in OOXML series palettes: six accents, monochrome, or one fading accent. */
export function chartStyleColors(style: number, count: number, book: Workbook, tick: () => void): string[] | undefined {
  const theme = book.unsupportedRecords?.find(record => record.kind === "theme")?.data;
  if (!theme || !Number.isInteger(style) || style < 1 || style > 48) return undefined;
  const colors = themeColors(metadataNode(theme)), variant = (style - 1) % 8;
  const size = variant < 2 ? 6 : 1;
  // LibreOffice's built-in chart formatter distributes cycles between -70% and +70%.
  // Its chart tint/shade uses gamma 2.3 with integer scRGB channels (0..100000).
  const tint = (hex: string, amount: number): string => amount === 0 ? hex.toLowerCase() : [0, 2, 4].map(offset => {
    const channel = Number.parseInt(hex.slice(offset, offset + 2), 16);
    const linear = Math.round((Math.trunc(channel * 100000 / 255) / 100000) ** 2.3 * 100000);
    const changed = Math.trunc(amount < 0 ? linear * (1 + amount) : 100000 - (100000 - linear) * (1 - amount));
    return Math.trunc(Math.round((changed / 100000) ** (1 / 2.3) * 100000) * 255 / 100000).toString(16).padStart(2, "0");
  }).join("");
  return Array.from({ length: count }, (_, index) => {
    tick();
    let color = colors[variant === 0 ? 1 : variant === 1 ? 4 + index % 6 : variant + 2]!;
    if (variant === 0) {
      const amounts = style < 41 ? [0.115, 0.45, 0.22, 0.075, 0.3, 0.7] : [0.95, 0.45, 0.22, 0.85, 0.3, 0.7];
      color = tint(color, amounts[index % 6]!);
    }
    const amount = (Math.floor(index / size) + 1) / (Math.ceil(count / size) + 1) * 1.4 - 0.7;
    return tint(color, Math.trunc(amount * 100000 + 0.5) / 100000);
  });
}

import type { MetadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { readXlsxColor, themeColors } from "@poe-code/spreadsheet-format-xlsx/xlsx-styles";

/** Calc conditional graphics use floating HSL rather than integer cell-style tints. */
export function xlsxConditionalColor(source: MetadataNode | undefined, theme: MetadataNode | undefined): [number, number, number] | undefined {
  if (!source) return undefined;
  const rgb = readXlsxColor({ ...source, attributes: { ...source.attributes, tint: "0" } }, themeColors(theme));
  const amount = Math.max(-1, Math.min(1, Number(source.attributes.tint ?? 0)));
  if (!rgb || !Number.isFinite(amount)) return undefined;
  const channels = [0, 2, 4].map(i => Number.parseInt(rgb.slice(i, i + 2), 16) / 255);
  const low = Math.min(...channels), high = Math.max(...channels), light = (low + high) / 2, delta = high - low;
  const next = amount < 0 ? light * (1 + amount) : light * (1 - amount) + amount;
  const saturation = delta === 0 ? 0 : delta / (1 - Math.abs(2 * light - 1));
  const chroma = (1 - Math.abs(2 * next - 1)) * saturation;
  return channels.map(channel => Math.round(255 * (delta === 0 ? next : (channel - light) * chroma / delta + next))) as [number, number, number];
}

import type { Cell } from "@poe-code/spreadsheet-engine";
import { SsconvertError } from "@poe-code/spreadsheet-engine/contracts";
import type { MetadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import type { PdfCellIcon } from "safe-bash-command-ssconvert/codecs/pdf";

const sets = ["3Arrows", "3ArrowsGray", "4Arrows", "4ArrowsGray", "5Arrows", "5ArrowsGray", "3Flags",
  "3TrafficLights1", "3TrafficLights2", "3Signs", "3Symbols", "3Symbols2", "4RedToBlack", "4Rating",
  "4TrafficLights", "5Rating", "5Quarters", "3Stars", "3Triangles", "5Boxes"];
type Point = readonly [number, number];
type Color = readonly [number, number, number];

function paths(name: string, band: number): NonNullable<PdfCellIcon["paths"]> {
  const count = Number(name[0]), fraction = band / (count - 1);
  const red: Color = [0.85, 0.15, 0.15], yellow: Color = [1, 0.75, 0], green: Color = [0.2, 0.65, 0.25];
  const color: Color = name.endsWith("Gray") ? [0.65 - fraction * 0.4, 0.65 - fraction * 0.4, 0.65 - fraction * 0.4]
    : band === 0 ? red : band === count - 1 ? green : yellow;
  const rect = (x: number, y: number, w: number, h: number): Point[] => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
  const circle = (radius = 0.45): Point[] => Array.from({ length: 32 }, (_, i) => [0.5 + radius * Math.cos(i * Math.PI / 16), 0.5 + radius * Math.sin(i * Math.PI / 16)]);
  if (name.includes("Arrows")) {
    const angle = (count === 4 ? [-Math.PI, -Math.PI * 0.75, -Math.PI * 0.25, 0][band]! : (fraction - 1) * Math.PI);
    const arrow: Point[] = [[0.5, 1], [1, 0.5], [0.7, 0.5], [0.7, 0], [0.3, 0], [0.3, 0.5], [0, 0.5]];
    return [{ color, points: arrow.map(([x, y]) => [0.5 + (x - 0.5) * Math.cos(angle) - (y - 0.5) * Math.sin(angle),
      0.5 + (x - 0.5) * Math.sin(angle) + (y - 0.5) * Math.cos(angle)]) }];
  }
  if (name === "3Flags") return [{ color: [0.3, 0.3, 0.3], points: rect(0.1, 0, 0.1, 1) },
    { color, points: [[0.2, 1], [0.95, 0.9], [0.75, 0.65], [0.95, 0.4], [0.2, 0.5]] }];
  if (name.includes("TrafficLights") || name === "4RedToBlack") {
    const shade = name === "4RedToBlack" ? [1 - fraction, 0, 0] as const
      : name === "4TrafficLights" ? ([[0, 0, 0], red, yellow, green] as const)[band]! : color;
    return [...(name === "3TrafficLights2" ? [{ color: [0, 0, 0] as const, points: rect(0, 0, 1, 1) }] : []), { color: shade, points: circle(0.4) }];
  }
  if (name === "3Signs" || name === "3Triangles") {
    const points: Point[] = name === "3Triangles" ? (band === 1 ? rect(0.1, 0.4, 0.8, 0.2) : band === 0 ? [[0, 1], [1, 1], [0.5, 0]] : [[0, 0], [1, 0], [0.5, 1]])
      : band === 0 ? [[0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]]
        : band === 1 ? [[0, 0], [1, 0], [0.5, 1]] : circle();
    return [{ color, points }];
  }
  if (name.startsWith("3Symbols")) {
    const foreground: Color = name === "3Symbols" ? [1, 1, 1] : color;
    const symbol: Point[] = band === 0 ? [[0.2, 0.3], [0.3, 0.2], [0.5, 0.4], [0.7, 0.2], [0.8, 0.3], [0.6, 0.5], [0.8, 0.7], [0.7, 0.8], [0.5, 0.6], [0.3, 0.8], [0.2, 0.7], [0.4, 0.5]]
      : band === 1 ? rect(0.44, 0.35, 0.12, 0.45) : [[0.15, 0.5], [0.3, 0.65], [0.43, 0.45], [0.75, 0.85], [0.88, 0.7], [0.43, 0.15]];
    return [...(name === "3Symbols" ? [{ color, points: circle() }] : []), { color: foreground, points: symbol },
      ...(band === 1 ? [{ color: foreground, points: rect(0.44, 0.15, 0.12, 0.12) }] : [])];
  }
  if (name.endsWith("Rating")) return Array.from({ length: count - 1 }, (_, i) => ({
    color: i < band ? [0.1, 0.55, 0.2] as const : [0.8, 0.8, 0.8] as const,
    points: rect(i / (count - 1), 0, 0.7 / (count - 1), (i + 1) / (count - 1))
  }));
  if (name === "5Quarters" || name === "5Boxes") {
    const outline = name === "5Boxes" ? rect(0, 0, 1, 1) : circle();
    const interior = name === "5Boxes" ? rect(0.08, 0.08, 0.84, 0.84) : circle(0.37);
    const fill: Point[] = [[0.5, 0.5], ...Array.from({ length: band * 8 + 1 }, (_, i) =>
      [0.5 + 0.37 * Math.sin(i * Math.PI / 16), 0.5 + 0.37 * Math.cos(i * Math.PI / 16)] as const)];
    return [{ color: [0, 0, 0], points: outline }, { color: [1, 1, 1], points: interior },
      ...(band ? [{ color: [0, 0, 0] as const, points: name === "5Boxes" ? rect(0.08, 0.08, 0.84 * fraction, 0.84) : fill }] : [])];
  }
  const star: Point[] = Array.from({ length: 10 }, (_, i) => {
    const angle = Math.PI / 2 + i * Math.PI / 5, radius = i % 2 ? 0.2 : 0.5;
    return [0.5 + radius * Math.cos(angle), 0.5 + radius * Math.sin(angle)];
  });
  return [{ color: band === 2 ? yellow : [0.75, 0.75, 0.75], points: star },
    ...(band === 1 ? [{ color: yellow, points: star.map(([x, y]) => [Math.min(x, 0.5), y] as const) }] : [])];
}

/** Resolve each rule once against its numeric population; source cells stay unchanged. */
export async function xlsxIconSets(rule: MetadataNode, cells: readonly Cell[], tick: () => void,
  evaluate: (expression: string) => Promise<number>): Promise<Map<Cell, PdfCellIcon>> {
  const unsupported = () => new SsconvertError("unsupported-feature", "Unsupported XLSX icon set");
  const set = rule.children.find(node => node.name === "iconSet" && node.namespace === rule.namespace);
  if (!set) throw unsupported();
  const name = set.attributes.iconSet ?? "3TrafficLights1", count = Number(name[0]);
  if (!sets.includes(name)) throw unsupported();
  const flag = (value: string | undefined, fallback: boolean): boolean => {
    if (value === undefined) return fallback;
    if (!["0", "1", "false", "true"].includes(value)) throw unsupported();
    return value === "1" || value === "true";
  };
  const showValue = flag(set.attributes.showValue, true), reverse = flag(set.attributes.reverse, false), custom = flag(set.attributes.custom, false);
  const stops = set.children.filter(node => node.name === "cfvo" && node.namespace === rule.namespace);
  const replacements = set.children.filter(node => node.name === "cfIcon" && node.namespace === rule.namespace);
  if (stops.length !== count || custom && replacements.length !== count) throw unsupported();
  const numbers = cells.flatMap(cell => {
    tick(); const value = cell.cachedResult ?? cell.value;
    return value.kind === "number" && Number.isFinite(value.value) ? [value.value] : [];
  }).sort((a, b) => { tick(); return a - b; });
  const thresholds: { value: number; inclusive: boolean }[] = [];
  for (const node of stops) {
    tick();
    const type = node.attributes.type, raw = node.attributes.val ?? node.children.find(child => child.name === "f")?.text;
    let value = Number(raw);
    if (type === "formula") value = await evaluate(raw ?? "");
    else if (type === "min" || type === "autoMin") value = numbers[0] ?? 0;
    else if (type === "max" || type === "autoMax") value = numbers.at(-1) ?? 0;
    else if (type === "percent" || type === "percentile") {
      if (!(value >= 0 && value <= 100)) throw unsupported();
      if (type === "percent") value = (numbers[0] ?? 0) + ((numbers.at(-1) ?? 0) - (numbers[0] ?? 0)) * value / 100;
      else {
        const rank = (numbers.length - 1) * value / 100, low = Math.max(0, Math.floor(rank));
        value = (numbers[low] ?? 0) + ((numbers[low + 1] ?? numbers[low] ?? 0) - (numbers[low] ?? 0)) * (rank - low);
      }
    } else if (type !== "num") throw unsupported();
    if (!Number.isFinite(value)) throw unsupported();
    thresholds.push({ value, inclusive: flag(node.attributes.gte, true) });
  }
  const result = new Map<Cell, PdfCellIcon>();
  for (const cell of cells) {
    tick();
    const value = cell.cachedResult ?? cell.value;
    if (value.kind !== "number" || !Number.isFinite(value.value)) continue;
    let band = 0;
    for (let i = 1; i < count; i++) {
      const threshold = thresholds[i]!;
      if (value.value > threshold.value || threshold.inclusive && value.value === threshold.value) band = i;
    }
    if (reverse) band = count - 1 - band;
    let selected = name;
    if (custom) {
      const replacement = replacements[band]!;
      selected = replacement.attributes.iconSet ?? "";
      band = Number(replacement.attributes.iconId);
      if (selected !== "NoIcons" && (!sets.includes(selected) || !Number.isInteger(band) || band < 0 || band >= Number(selected[0]))) throw unsupported();
    }
    result.set(cell, selected === "3Arrows" ? { direction: (["down", "right", "up"] as const)[band]!, showValue }
      : { paths: selected === "NoIcons" ? [] : paths(selected, band), showValue });
  }
  return result;
}

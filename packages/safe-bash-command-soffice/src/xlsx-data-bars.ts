import type { Cell } from "@poe-code/spreadsheet-engine";
import { SsconvertError } from "@poe-code/spreadsheet-engine/contracts";
import type { MetadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { xlsxConditionalColor } from "./xlsx-conditional-color.js";
import type { PdfDataBar } from "safe-bash-command-ssconvert/codecs/pdf";

/** Resolve linked x14 overrides once, against the complete rule population. */
export function xlsxDataBars(rule: MetadataNode, linked: MetadataNode | undefined, cells: readonly Cell[], theme: MetadataNode | undefined, tick: () => void): Map<Cell, PdfDataBar> {
  const result = new Map<Cell, PdfDataBar>();
  const classic = rule.children.find(node => node.name === "dataBar");
  const extended = linked?.children.find(node => node.name === "dataBar");
  const bar = extended ?? classic;
  if (!bar) return result;
  const unsupported = () => new SsconvertError("unsupported-feature", "Unsupported XLSX data bar threshold or attributes");
  const attributes = { ...classic?.attributes, ...bar.attributes };
  const axisPosition = attributes.axisPosition ?? (extended ? "automatic" : "none");
  if (!["automatic", "middle", "none"].includes(axisPosition)) throw unsupported();
  const numbers: number[] = [];
  for (const cell of cells) {
    tick(); const value = cell.cachedResult ?? cell.value;
    if (value.kind === "number" && Number.isFinite(value.value)) numbers.push(value.value);
  }
  if (!numbers.length) return result;
  numbers.sort((a, b) => { tick(); return a - b; });
  const minimum = numbers[0]!, maximum = numbers.at(-1)!;
  const thresholds = bar.children.filter(node => node.name === "cfvo");
  const threshold = (node: MetadataNode | undefined): number => {
    const type = node?.attributes.type;
    const value = Number(node?.attributes.val ?? node?.children.find(child => child.name === "f")?.text);
    if (type === "min") return minimum;
    if (type === "max") return maximum;
    if (type === "autoMin") return Math.min(0, minimum);
    if (type === "autoMax") return Math.max(0, maximum);
    if (!Number.isFinite(value)) throw unsupported();
    if (type === "num") return value;
    if ((type === "percent" || type === "percentile") && value >= 0 && value <= 100) {
      if (type === "percent") return minimum + (maximum - minimum) * value / 100;
      const index = (numbers.length - 1) * value / 100, low = Math.floor(index);
      return numbers[low]! + (numbers[Math.ceil(index)]! - numbers[low]!) * (index - low);
    }
    throw unsupported();
  };
  const low = threshold(thresholds[0]), high = threshold(thresholds[1]);
  // LibreOffice imports length limits from the classic rule; x14 supplies the axis mode.
  const lengths = classic?.attributes ?? attributes;
  const minLength = Number(lengths.minLength ?? 10) / 100, maxLength = Number(lengths.maxLength ?? 90) / 100;
  if (![minLength, maxLength].every(Number.isFinite) || minLength < 0 || maxLength > 1 || minLength > maxLength || low > high) throw unsupported();
  const colorNode = bar.children.find(node => node.name === "fillColor" || node.name === "color") ?? classic?.children.find(node => node.name === "color");
  const color = xlsxConditionalColor(colorNode, theme);
  if (!color) throw unsupported();
  const negative = xlsxConditionalColor(bar.children.find(node => node.name === "negativeFillColor"), theme) ?? [255, 0, 0];
  const axisColor = xlsxConditionalColor(bar.children.find(node => node.name === "axisColor"), theme) ?? [0, 0, 0];
  for (const cell of cells) {
    tick(); const value = cell.cachedResult ?? cell.value;
    if (value.kind !== "number" || !Number.isFinite(value.value)) continue;
    const fraction = high === low ? 1 : Math.max(0, Math.min(1, (value.value - low) / (high - low)));
    let start = 0, end = minLength + (maxLength - minLength) * fraction;
    if (axisPosition === "middle") {
      start = 0.5;
      const magnitude = Math.max(Math.abs(low), Math.abs(high));
      end = magnitude === 0 ? start : start + 0.5 * maxLength * Math.max(low, Math.min(high, value.value)) / magnitude;
    } else if (axisPosition === "automatic") {
      start = low < 0 ? (high <= 0 ? 1 : -low / (high - low)) : 0;
      end = high === low ? (value.value === 0 ? start : value.value < 0 ? 0 : 1) : fraction;
    }
    const reverse = attributes.direction === "rightToLeft";
    result.set(cell, { start: reverse ? 1 - start : start, end: reverse ? 1 - end : end,
      color: (value.value < 0 && extended && attributes.negativeBarColorSameAsPositive !== "1" ? negative : color).map(channel => channel / 255) as [number, number, number],
      ...(axisPosition !== "none" && start > 0 && start < 1 ? { axisColor: axisColor.map(channel => channel / 255) as [number, number, number] } : {}),
      gradient: !["0", "false"].includes(attributes.gradient ?? "1"), showValue: !["0", "false"].includes(attributes.showValue ?? "1") });
  }
  return result;
}

import type { Cell } from "@poe-code/spreadsheet-engine";
import { SsconvertError } from "@poe-code/spreadsheet-engine/contracts";
import type { MetadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import type { PdfCellIcon } from "safe-bash-command-ssconvert/codecs/pdf";

/** Resolve classic numeric three-arrow rules without changing the source cells. */
export function xlsxIconSets(rule: MetadataNode, cells: readonly Cell[], tick: () => void): Map<Cell, PdfCellIcon> {
  const unsupported = () => new SsconvertError("unsupported-feature", "Unsupported XLSX icon set");
  const set = rule.children.find(node => node.name === "iconSet" && node.namespace === rule.namespace);
  if (rule.namespace !== "http://schemas.openxmlformats.org/spreadsheetml/2006/main" || !set || set.attributes.iconSet !== "3Arrows") throw unsupported();
  const flag = (value: string | undefined, fallback: boolean): boolean => {
    if (value === undefined) return fallback;
    if (!["0", "1", "false", "true"].includes(value)) throw unsupported();
    return value === "1" || value === "true";
  };
  const showValue = flag(set.attributes.showValue, true), reverse = flag(set.attributes.reverse, false);
  if (flag(set.attributes.custom, false) || set.children.length !== 3) throw unsupported();
  const thresholds = set.children.map((node, index) => {
    tick();
    if (node.name !== "cfvo" || node.namespace !== rule.namespace || (node.attributes.type !== "num" && !(index === 0 && node.attributes.type === "percent" && node.attributes.val === "0")) || !node.attributes.val?.trim()) throw unsupported();
    const value = Number(node.attributes.val), inclusive = flag(node.attributes.gte, true);
    if (!Number.isFinite(value)) throw unsupported();
    return { value, inclusive };
  });
  if (thresholds[1]!.value > thresholds[2]!.value) throw unsupported();
  const result = new Map<Cell, PdfCellIcon>();
  for (const cell of cells) {
    tick();
    const value = cell.cachedResult ?? cell.value;
    if (value.kind !== "number" || !Number.isFinite(value.value)) continue;
    let band = 0;
    for (let i = 1; i < 3; i++) {
      const threshold = thresholds[i]!;
      if (value.value > threshold.value || threshold.inclusive && value.value === threshold.value) band = i;
    }
    result.set(cell, { direction: (["down", "right", "up"] as const)[reverse ? 2 - band : band]!, showValue });
  }
  return result;
}

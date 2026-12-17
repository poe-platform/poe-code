import { ident } from "css-tree/utils";
import type { CssNode } from "css-tree";

export function cssLength(value: CssNode | undefined): number | undefined {
  if (value?.type === "Number" && Number(value.value) === 0) return 0;
  if (value?.type !== "Dimension") return undefined;
  const unit = ident.decode(value.unit).toLowerCase();
  const scale = unit === "pt" ? 1 : unit === "pc" ? 12 : unit === "px" ? 0.75 : unit === "in" ? 72 : unit === "cm" ? 72 / 2.54 : unit === "mm" ? 72 / 25.4 : undefined;
  const twips = Math.round(Number(value.value) * (scale ?? NaN) * 20);
  return Number.isSafeInteger(twips) && Math.abs(twips) <= 2147483647 ? twips / 20 : undefined;
}

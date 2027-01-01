import { renderSvg as renderGraphvizSvg, type GraphLayout } from "@poe-code/graphviz-ast";
import type { GraphvizCommandsOptions } from "./common.js";

export function renderSvg(
  layout: GraphLayout,
  maxOutputBytes = 16 * 1024 * 1024,
  checkBudget?: () => void,
  options: Pick<GraphvizCommandsOptions, "drawingStyle"> = {}
): string {
  // Apply at this boundary so older published renderers need no style support.
  const svg = renderGraphvizSvg(layout, maxOutputBytes, checkBudget);
  if (!options.drawingStyle) return svg;
  checkBudget?.();
  const styled = options.drawingStyle.styleSvg(svg);
  checkBudget?.();
  if (styled.length > maxOutputBytes || new TextEncoder().encode(styled).length > maxOutputBytes)
    throw new RangeError("output byte limit exceeded");
  return styled;
}

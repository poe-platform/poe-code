import { renderSvg as renderGraphvizSvg, type GraphLayout } from "@poe-code/graphviz-ast";
import type { GraphvizCommandsOptions } from "./common.js";

const identityDrawingStyle = Object.freeze({ styleSvg: (svg: string) => svg });

export function renderSvg(
  layout: GraphLayout,
  maxOutputBytes = 16 * 1024 * 1024,
  checkBudget?: () => void,
  options: Pick<GraphvizCommandsOptions, "drawingStyle"> = {}
): string {
  // Apply at this boundary so older published renderers need no style support.
  const svg = renderGraphvizSvg(layout, maxOutputBytes, checkBudget);
  const drawingStyle = options.drawingStyle ?? identityDrawingStyle;
  checkBudget?.();
  const styled = drawingStyle.styleSvg(svg);
  checkBudget?.();
  if (styled === svg) return svg;
  if (styled.length > maxOutputBytes || new TextEncoder().encode(styled).length > maxOutputBytes)
    throw new RangeError("output byte limit exceeded");
  return styled;
}

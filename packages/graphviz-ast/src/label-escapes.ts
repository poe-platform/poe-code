import { isHtmlId, type Attributes, type DotGraph } from "./dot.js";
import type { LayoutOptions } from "./layout.js";
import type { GraphModel } from "./model.js";

/** Expand once in the resolved scope, before either measurement or rendering. */
export function expandLabels(graph: DotGraph, model: GraphModel, options: LayoutOptions): void {
  let bytes = 0;
  let work = 0;
  const encoder = new TextEncoder();
  const sizes = new Map<string, number>();
  const charge = (value: string) => {
    options.checkBudget?.();
    let size = sizes.get(value);
    if (size === undefined) {
      size = encoder.encode(value).length;
      sizes.set(value, size);
    }
    bytes += size;
    work += value.length;
    if (bytes > (options.maxOutputBytes ?? 16 * 1024 * 1024))
      throw new RangeError("output byte limit exceeded");
    if (work > (options.maxLayoutCost ?? 100_000_000))
      throw new RangeError("graph layout cost limit exceeded");
  };
  const expand = (attributes: Attributes, names: Record<string, string>) => {
    for (const key of ["label", "xlabel", "headlabel", "taillabel"]) {
      const label = attributes[key];
      if (label === undefined || !label.includes("\\") || isHtmlId(attributes, key, label)) continue;
      let result = "";
      for (let i = 0; i < label.length; i++) {
        const c = label[i]!;
        if (c === "\\" && i + 1 < label.length) {
          const escaped = label[++i]!;
          const replacement = Object.hasOwn(names, escaped) ? names[escaped] : undefined;
          if (replacement !== undefined) {
            charge(replacement);
            // The line parser still owns \n/\l/\r. Protect literal names from it.
            result += replacement.split("\\").join("\\\\");
          } else {
            charge(escaped === "\\" ? "\\" : "\\" + escaped);
            result += "\\" + escaped;
          }
        } else {
          const value = String.fromCodePoint(label.codePointAt(i)!);
          charge(value);
          result += value;
          i += value.length - 1;
        }
      }
      attributes[key] = result;
    }
  };
  const G = graph.id ?? "G";
  expand(model.attributes, { G });
  for (const cluster of model.clusters) expand(cluster.attributes, { G: cluster.id });
  for (const node of model.nodes) expand(node.attributes, { G, N: node.id });
  for (const edge of model.edges) {
    const T = edge.tail.id;
    const H = edge.head.id;
    expand(edge.attributes, { G, T, H, E: T + (graph.directed ? "->" : "--") + H });
  }
}

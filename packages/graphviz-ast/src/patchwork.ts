import type { Attributes, DotGraph } from "./dot.js";
import type { GraphLayout, LayoutCluster, LayoutNode, LayoutOptions } from "./layout.js";
import type { GraphModel } from "./model.js";

interface Tile {
  area: number;
  children: Tile[];
  childArea: number;
  node?: LayoutNode;
  cluster?: LayoutCluster;
}
interface Rectangle { x: number; y: number; width: number; height: number }

/** Squarified treemaps: area is in thousands of square points; edges do not affect placement. */
export function patchwork(graph: DotGraph, model: GraphModel, options: LayoutOptions): GraphLayout {
  let work = 0;
  const check = () => {
    options.checkBudget?.();
    if (++work > (options.maxLayoutCost ?? 100_000_000))
      throw new RangeError("graph layout cost limit exceeded");
  };
  const positive = (value: number) => {
    if (!Number.isFinite(value) || value <= 0)
      throw new RangeError("unrepresentable patchwork geometry");
    return value;
  };
  const area = (attributes: Attributes) => {
    const value = Number.parseFloat(attributes.area ?? "1");
    return positive((Number.isNaN(value) || value <= 0 ? 1 : value) * 1000);
  };
  const nodes: LayoutNode[] = model.nodes.map(node => ({
    ...node, attributes: { ...node.attributes, shape: "box" },
    x: 0, y: 0, width: 0, height: 0, rank: 0, ports: {}
  }));
  const clusters: LayoutCluster[] = model.clusters.map(cluster => ({
    ...cluster, x: 0, y: 0, width: 0, height: 0
  }));
  const nodeById = new Map(nodes.map(node => [node.id, node]));
  const children = new Map<string | undefined, Tile[]>();
  const assigned = new Set<string>();
  const group = (attributes: Attributes, nested: Tile[]): Tile => {
    let childArea = 0;
    for (const tile of nested) { check(); childArea += tile.area; }
    const inset = Math.max(0, Number.parseFloat(attributes.inset ?? "0") || 0);
    return {
      children: nested, childArea,
      area: nested.length ? positive((Math.sqrt(childArea) + 2 * inset) ** 2) : area(attributes)
    };
  };
  // Resolved clusters are in postorder. The deepest, first cluster owns a shared node.
  for (const cluster of clusters) {
    check();
    const nested = children.get(cluster.id) ?? [];
    for (const id of cluster.nodes) {
      check();
      if (assigned.has(id)) continue;
      assigned.add(id);
      const node = nodeById.get(id)!;
      nested.push({ node, area: area(node.attributes), children: [], childArea: 0 });
    }
    const siblings = children.get(cluster.parent) ?? [];
    siblings.push({ ...group(cluster.attributes, nested), cluster });
    children.set(cluster.parent, siblings);
  }
  const nested = children.get(undefined) ?? [];
  for (const node of nodes) {
    check();
    if (!assigned.has(node.id))
      nested.push({ node, area: area(node.attributes), children: [], childArea: 0 });
  }
  const root = group(model.attributes, nested);
  const size = nested.length ? positive(Math.sqrt(root.area + 0.1)) : 0;
  const place = (tile: Tile, rectangle: Rectangle): void => {
    check();
    const { x, y, width, height } = rectangle;
    if (tile.node) {
      Object.assign(tile.node, { x: x + width / 2, y: y + height / 2, width, height });
      return;
    }
    if (tile.cluster) Object.assign(tile.cluster, rectangle);
    if (!tile.children.length) return;
    const sorted = tile.children.sort((a, b) => { check(); return b.area - a.area; });
    // Shrink equally on all sides to leave the group's inset while retaining its aspect ratio.
    const shrink = (width + height - Math.hypot(height - width, 2 * Math.sqrt(tile.childArea))) / 2;
    let left = x + shrink / 2, top = y + shrink / 2;
    let remainingWidth = positive(width - shrink), remainingHeight = positive(height - shrink);
    for (let start = 0; start < sorted.length;) {
      check();
      const short = Math.min(remainingWidth, remainingHeight);
      let end = start + 1, sum = sorted[start]!.area;
      const largest = sum;
      let worst = Math.max(sum / (short * short), (short * short) / sum);
      while (end < sorted.length) {
        check();
        const nextSum = sum + sorted[end]!.area;
        const aspect = Math.max(nextSum ** 2 / (short ** 2 * sorted[end]!.area), short ** 2 * largest / nextSum ** 2);
        if (aspect > worst) break;
        sum = nextSum;
        worst = aspect;
        end++;
      }
      const horizontal = remainingWidth <= remainingHeight;
      const thickness = positive(sum / short);
      let offset = 0;
      for (let i = start; i < end; i++) {
        check();
        const item = sorted[i]!;
        const length = positive(item.area / thickness);
        // Reject rectangles lost to floating-point precision instead of emitting NaN or overlaps.
        if (offset + length === offset || (horizontal ? left : top) + offset + length === (horizontal ? left : top) + offset)
          throw new RangeError("unrepresentable patchwork geometry");
        place(item, horizontal
          ? { x: left + offset, y: top, width: length, height: thickness }
          : { x: left, y: top + offset, width: thickness, height: length });
        offset += length;
      }
      if (horizontal) { top += thickness; remainingHeight -= thickness; }
      else { left += thickness; remainingWidth -= thickness; }
      start = end;
      if (start < sorted.length) { positive(remainingWidth); positive(remainingHeight); }
    }
  };
  if (size) place(root, { x: 0, y: 0, width: size, height: size });
  return {
    ...(graph.id === undefined ? {} : { id: graph.id }),
    directed: graph.directed, strict: graph.strict, attributes: model.attributes,
    width: size, height: size, nodes, clusters,
    edges: model.edges.map(edge => ({ ...edge, reversed: false, points: [], path: "", label: { x: 0, y: 0 } }))
  };
}

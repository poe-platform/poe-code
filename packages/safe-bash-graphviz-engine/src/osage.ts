import {
  labelSize,
  layoutGraph,
  type Attributes,
  type DotGraph,
  type GraphLayout,
  type LayoutCluster,
  type LayoutOptions
} from "@poe-code/graphviz-ast";
import { UsageError } from "./index.js";

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
  attributes: Attributes;
  children?: Box[];
  node?: number;
  cluster?: LayoutCluster;
}

/** Osage packs cluster rectangles recursively, independently of graph edges. */
export function osageGraph(
  ast: DotGraph,
  graph: GraphLayout,
  options: LayoutOptions,
  reserve?: (bytes: number) => void
): GraphLayout {
  let remaining = options.maxLayoutCost ?? 100000000;
  const tick = () => {
    options.checkBudget?.();
    if (--remaining < 0) throw new UsageError("graph layout cost limit exceeded");
  };
  reserve?.((graph.nodes.length + graph.clusters.length + 1) * 1024);
  const used = new Set<number>();
  const nodeIndex = new Map(graph.nodes.map((node, i) => [node.id, i]));
  const pack = (attributes: Attributes, cluster?: LayoutCluster): Box => {
    tick();
    const children: Box[] = graph.clusters
      .filter(child => child.parent === cluster?.id)
      .map(child => pack(child.attributes, child));
    for (const id of cluster?.nodes ?? graph.nodes.map(node => node.id)) {
      tick();
      const i = nodeIndex.get(id)!;
      if (used.has(i)) continue;
      used.add(i);
      const node = graph.nodes[i]!;
      children.push({ x: 0, y: 0, width: node.width, height: node.height,
        attributes: node.attributes, node: i });
    }
    const parsed = Number.parseInt(attributes.pack ?? "", 10);
    // Leave a routing channel between titled groups unless pack sets the spacing.
    const channel = !cluster && graph.edges.length > 0 &&
      children.some(child => child.cluster?.attributes.label);
    const gap = Number.isFinite(parsed) && parsed >= 0 ? parsed : channel ? 18 : 4;
    if (!Number.isSafeInteger(gap)) throw new UsageError("invalid osage pack spacing");
    const mode = attributes.packmode ?? "array";
    if (["node", "cluster", "graph"].includes(mode)) packGraph(children, gap, tick);
    else packArray(children, mode, gap, tick);
    let left = Math.min(...children.map(child => child.x));
    let bottom = Math.min(...children.map(child => child.y));
    let width = Math.max(...children.map(child => child.x + child.width)) - left;
    let height = Math.max(...children.map(child => child.y + child.height)) - bottom;
    const label = labelSize(attributes);
    if (!children.length) {
      left = bottom = 0;
      width = attributes.label ? label.width : 18;
      height = attributes.label ? label.height : 18;
    }
    if (attributes.label && label.width > width) {
      left -= (label.width - width) / 2;
      width = label.width;
    }
    // Empty, unlabelled clusters have Graphviz's fixed 18-point rectangle.
    const margin = cluster && (children.length || attributes.label) ? gap / 2 : 0;
    const labelHeight = attributes.label ? label.height + 8 : 0;
    for (const child of children) {
      child.x += margin - left;
      child.y += margin - bottom + ((attributes.labelloc ?? (cluster ? "t" : "b")) === "b" ? labelHeight : 0);
    }
    return { x: 0, y: 0, width: width + 2 * margin, height: height + 2 * margin + labelHeight,
      attributes, children, ...(cluster ? { cluster } : {}) };
  };
  const root = pack(graph.attributes);
  if (!Number.isFinite(root.width) || !Number.isFinite(root.height))
    throw new UsageError("osage geometry must be finite");
  const positions = graph.nodes.map(() => ({ x: 0, y: 0 }));
  const clusters: LayoutCluster[] = [];
  const place = (box: Box, x: number, y: number) => {
    tick();
    x += box.x;
    y += box.y;
    if (box.node !== undefined)
      positions[box.node] = { x: x + box.width / 2, y: root.height - y - box.height / 2 };
    if (box.cluster) clusters.push({ ...box.cluster, x, y: root.height - y - box.height,
      width: box.width, height: box.height });
    for (const child of box.children ?? []) place(child, x, y);
  };
  place(root, 0, 0);
  // Reuse node outlines, ports and edge routing, with the packed positions. Cluster
  // bounds come from the packing tree, not the layered layout's cluster margins.
  const routed = layoutGraph({ ...ast, statements: [
    { kind: "attributes", target: "graph", attributes: {
      ...graph.attributes, label: "", margin: "0", pad: graph.attributes.pad ?? "0", splines: graph.attributes.splines ?? "line"
    } },
    ...graph.nodes.map(node => ({ kind: "node" as const, node: { id: node.id }, attributes: node.attributes })),
    ...graph.edges.map(edge => ({ kind: "edge" as const, endpoints: [edge.tail, edge.head], attributes: edge.attributes }))
  ] }, { ...options, maxLayoutCost: remaining, positions });
  const dx = routed.nodes.length ? routed.nodes[0]!.x - positions[0]!.x : 0;
  const dy = routed.nodes.length ? routed.nodes[0]!.y - positions[0]!.y : 0;
  for (const cluster of clusters) { cluster.x += dx; cluster.y += dy; }
  routed.clusters = graph.clusters.map(cluster => clusters.find(item => item.id === cluster.id)!);
  routed.attributes = { ...graph.attributes, splines: graph.attributes.splines ?? "line" };
  routed.width = Math.max(routed.width, root.width + 2 * dx);
  routed.height = Math.max(routed.height, root.height + 2 * dy);
  // Routing ran without clusters. Keep its labels clear of the restored titles.
  for (const edge of routed.edges) {
    if (!edge.attributes.label || edge.attributes.style?.includes("invis")) continue;
    const size = labelSize(edge.attributes);
    for (const cluster of routed.clusters) {
      tick();
      if (!cluster.attributes.label) continue;
      const title = labelSize(cluster.attributes);
      if (Math.abs(edge.label.x - cluster.x - cluster.width / 2) < (size.width + title.width) / 2 + 6
        && Math.abs(edge.label.y - cluster.y - title.height / 2 - 6) < (size.height + title.height) / 2 + 6) {
        edge.label.x = routed.width + size.width / 2 + 8;
        routed.width += size.width + 16;
        break;
      }
    }
  }
  return routed;
}

function packArray(boxes: Box[], mode: string, gap: number, tick: () => void): void {
  if (!boxes.length) return;
  let suffix = mode.startsWith("array") ? mode.slice(5) : "";
  if (suffix.startsWith("_")) suffix = suffix.slice(1);
  let flags = "";
  while (suffix && "ciutblr".includes(suffix[0]!)) {
    flags += suffix[0];
    suffix = suffix.slice(1);
  }
  const requested = Number.parseInt(suffix, 10);
  const size = requested > 0 ? Math.min(requested, boxes.length) : Math.ceil(Math.sqrt(boxes.length));
  const columns = flags.includes("c") ? Math.ceil(boxes.length / size) : size;
  const rows = Math.ceil(boxes.length / columns);
  const order = [...boxes];
  if (flags.includes("u") && boxes.some(box => box.attributes.sortv !== undefined)) order.sort((a, b) => {
    tick();
    return Math.max(0, Number.parseInt(a.attributes.sortv ?? "0", 10) || 0)
      - Math.max(0, Number.parseInt(b.attributes.sortv ?? "0", 10) || 0);
  });
  else if (!flags.includes("i")) order.sort((a, b) => {
    tick();
    return b.width + b.height - a.width - a.height;
  });
  const column = (i: number) => flags.includes("c") ? Math.floor(i / size) : i % columns;
  const row = (i: number) => flags.includes("c") ? i % size : Math.floor(i / columns);
  const widths = Array<number>(columns).fill(0);
  const heights = Array<number>(flags.includes("c") ? size : rows).fill(0);
  order.forEach((box, i) => {
    tick();
    widths[column(i)] = Math.max(widths[column(i)]!, box.width + gap);
    heights[row(i)] = Math.max(heights[row(i)]!, box.height + gap);
  });
  const xs = [0];
  for (const width of widths) xs.push(xs.at(-1)! + width);
  const ys = [heights.reduce((a, b) => a + b, 0)];
  for (const height of heights) ys.push(ys.at(-1)! - height);
  order.forEach((box, i) => {
    tick();
    const c = column(i), r = row(i);
    // Upstream packing rounds integer translations, while node sizes stay fractional.
    box.x = Math.round(flags.includes("l") ? xs[c]! : flags.includes("r")
      ? xs[c + 1]! - box.width : (xs[c]! + xs[c + 1]! - box.width) / 2);
    box.y = Math.round(flags.includes("t") ? ys[r]! - box.height : flags.includes("b")
      ? ys[r + 1]! : (ys[r]! + ys[r + 1]! - box.height) / 2);
  });
}

/** Graph packing searches a grid outwards from the origin for disjoint rectangles. */
function packGraph(boxes: Box[], gap: number, tick: () => void): void {
  if (!boxes.length) return;
  const a = 100 * boxes.length - 1;
  let b = 0, c = 0;
  for (const box of boxes) {
    b -= box.width + box.height + 4 * gap;
    c -= (box.width + 2 * gap) * (box.height + 2 * gap);
  }
  const step = Math.max(1, Math.trunc((-b + Math.sqrt(b * b - 4 * a * c)) / (2 * a)));
  const extent = (length: number) => Math.ceil((length + 2 * gap) / step);
  const order = [...boxes].sort((a, b) => {
    tick();
    return extent(b.width) + extent(b.height) - extent(a.width) - extent(a.height);
  });
  const occupied: { left: number; right: number; bottom: number; top: number }[] = [];
  for (const [i, box] of order.entries()) {
    const fits = (x: number, y: number) => {
      tick();
      const candidate = { left: x - Math.round(gap ? 1 + (gap - 1) / step : 0),
        bottom: y - Math.round(gap ? 1 + (gap - 1) / step : 0),
        right: x + Math.round((Math.round(box.width) + gap) / step),
        top: y + Math.round((Math.round(box.height) + gap) / step) };
      for (const other of occupied) {
        tick();
        if (candidate.left <= other.right && candidate.right >= other.left
          && candidate.bottom <= other.top && candidate.top >= other.bottom) return false;
      }
      occupied.push(candidate);
      box.x = x * step;
      box.y = y * step;
      return true;
    };
    if (i === 0 && fits(Math.trunc(-extent(box.width) / 2), Math.trunc(-extent(box.height) / 2))) continue;
    if (fits(0, 0)) continue;
    let placed = false;
    for (let radius = 1; !placed; radius++) {
      // Wide boxes start below the origin; tall boxes start to its left.
      const wide = Math.ceil(box.width) >= Math.ceil(box.height);
      let x = wide ? 0 : -radius, y = wide ? -radius : 0;
      const corners = wide
        ? [[radius, -radius], [radius, radius], [-radius, radius], [-radius, -radius], [0, -radius]]
        : [[-radius, -radius], [radius, -radius], [radius, radius], [-radius, radius], [-radius, 0]];
      for (const [endX, endY] of corners) {
        const dx = Math.sign(endX! - x), dy = Math.sign(endY! - y);
        while (x !== endX || y !== endY) {
          if (fits(x, y)) { placed = true; break; }
          x += dx; y += dy;
        }
        if (placed) break;
      }
    }
  }
}

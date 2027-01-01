import { isHtmlId, type Attributes, type DotGraph, type NodeRef } from "./dot.js";
import { endpointLabels, type EndpointLabel } from "./endpoint-labels.js";
import { expandLabels } from "./label-escapes.js";
import { resolveGraph } from "./model.js";
import { patchwork } from "./patchwork.js";
import { htmlLabel } from "./html-label.js";
import { polygonVertices } from "./polygons.js";
import { placeExternalLabels, type ExternalLabel } from "./xlabel.js";
import { finite, formatNumber as fmt } from "./numbers.js";
import {
  nodeSize,
  labelSize,
  numeric,
  pair,
  recordFields,
  labelLines,
  textWidth,
  type RecordField
} from "./metrics.js";
import {
  feedbackOrder,
  assignRanks,
  minimizeCrossings,
  assignCoordinates,
  type Arc,
  type Vertex
} from "./layered.js";
export interface Point {
  x: number;
  y: number;
}
export interface LayoutNode extends Point {
  id: string;
  width: number;
  height: number;
  rank: number;
  attributes: Attributes;
  ports: Record<string, Point & { width: number; height: number; inset?: number }>;
  xlabel?: ExternalLabel;
}
export interface LayoutEdge {
  tail: NodeRef;
  head: NodeRef;
  attributes: Attributes;
  reversed: boolean;
  points: Point[];
  splines?: { points: Point[]; markers: { kind: string; point: Point }[] }[];
  path: string;
  label: Point;
  endpointLabels?: EndpointLabel[];
  xlabel?: ExternalLabel;
}
export interface LayoutCluster {
  id: string;
  attributes: Attributes;
  nodes: string[];
  parent?: string;
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface GraphLayout {
  id?: string;
  directed: boolean;
  strict: boolean;
  attributes: Attributes;
  width: number;
  height: number;
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  clusters: LayoutCluster[];
}
export interface LayoutOptions {
  checkBudget?: () => void;
  maxLayoutCost?: number;
  maxOutputBytes?: number;
  positions?: readonly Point[];
  graph?: Attributes;
  node?: Attributes;
  edge?: Attributes;
}
const xy = (p: Point) => `${fmt(p.x)},${fmt(p.y)}`;

/** Cubic uniform B-spline segments, clamped to the two edge endpoints. */
function splinePath(points: Point[], horizontal: boolean): string {
  if (points.length < 2) return "";
  if (points.length === 2) {
    const a = points[0]!;
    const b = points[1]!;
    const mid = horizontal ? (a.x + b.x) / 2 : (a.y + b.y) / 2;
    return `M${xy(a)}C${xy(horizontal ? { x: mid, y: a.y } : { x: a.x, y: mid })} ${xy(horizontal ? { x: mid, y: b.y } : { x: b.x, y: mid })} ${xy(b)}`;
  }
  const p = [points[0]!, points[0]!, ...points, points.at(-1)!, points.at(-1)!];
  let result = `M${xy(points[0]!)}`;
  for (let i = 0; i + 3 < p.length; i++) {
    const a = p[i]!;
    const b = p[i + 1]!;
    const c = p[i + 2]!;
    const d = p[i + 3]!;
    const c1 = { x: (2 * b.x + c.x) / 3, y: (2 * b.y + c.y) / 3 };
    const c2 = { x: (b.x + 2 * c.x) / 3, y: (b.y + 2 * c.y) / 3 };
    const end = { x: (b.x + 4 * c.x + d.x) / 6, y: (b.y + 4 * c.y + d.y) / 6 };
    // First degenerate segment is omitted; the final clamped segment reaches the endpoint.
    if (i > 0) result += `C${xy(c1)} ${xy(c2)} ${xy(end)}`;
    void a;
  }
  return result;
}
function boundary(node: LayoutNode, toward: Point, ref: NodeRef, clip: string | undefined): Point {
  const field = ref.port === undefined ? undefined : node.ports[ref.port];
  const center = field ?? node;
  let dx = toward.x - center.x;
  let dy = toward.y - center.y;
  const directions: Record<string, [number, number]> = {
    n: [0, -1],
    ne: [1, -1],
    e: [1, 0],
    se: [1, 1],
    s: [0, 1],
    sw: [-1, 1],
    w: [-1, 0],
    nw: [-1, -1]
  };
  if (ref.compass === "c" || (clip === "false" && (!ref.compass || ref.compass === "_")))
    return { x: center.x, y: center.y };
  if (ref.compass && directions[ref.compass]) [dx, dy] = directions[ref.compass]!;
  if (!dx && !dy) dy = 1;
  const rx = center.width / 2;
  const ry = center.height / 2;
  if (field && (!ref.compass || ref.compass === "_")) {
    // Prefer the exposed face toward the next waypoint. A neighboring field
    // can block that face, in which case approach from above or below.
    const inset = (field.inset ?? 0) + 1e-6;
    const sides = [
      { x: -1, y: 0, gap: field.x - rx - node.x + node.width / 2 },
      { x: 1, y: 0, gap: node.x + node.width / 2 - field.x - rx },
      { x: 0, y: -1, gap: field.y - ry - node.y + node.height / 2 },
      { x: 0, y: 1, gap: node.y + node.height / 2 - field.y - ry }
    ];
    const score = (side: Point) => dx * side.x + dy * side.y;
    const side = sides.filter(s => s.gap <= inset).sort((a, b) => score(b) - score(a))[0];
    if (side) {
      const offset = (delta: number, radius: number) =>
        Math.max(-radius / 2, Math.min(radius / 2, delta * radius / Math.max(1, score(side))));
      return {
        x: field.x + (side.x ? side.x * rx : field.width === node.width ? offset(dx, rx) : 0),
        y: field.y + (side.y ? side.y * ry : field.height === node.height ? offset(dy, ry) : 0)
      };
    }
  }
  const shape = center === node ? (node.attributes.shape ?? "ellipse") : "box";
  let scale: number;
  if (["ellipse", "oval", "circle", "doublecircle"].includes(shape))
    scale = 1 / Math.sqrt((dx * dx) / (rx * rx) + (dy * dy) / (ry * ry));
  else {
    scale = Math.min(dx ? rx / Math.abs(dx) : Infinity, dy ? ry / Math.abs(dy) : Infinity);
    const vertices =
      center === node ? polygonVertices(node.attributes, node.width, node.height) : undefined;
    if (vertices) {
      for (let i = 0; i < vertices.length; i++) {
        const a = vertices[i]!,
          b = vertices[(i + 1) % vertices.length]!;
        const ex = b.x - a.x,
          ey = b.y - a.y;
        const cross = dx * ey - dy * ex;
        if (!cross) continue;
        const t = (a.x * ey - a.y * ex) / cross;
        const u = (a.x * dy - a.y * dx) / cross;
        if (t >= 0 && u >= 0 && u <= 1) scale = Math.min(scale, t);
      }
    }
  }
  return { x: finite(center.x + dx * scale), y: finite(center.y + dy * scale) };
}
function ports(node: LayoutNode, horizontal: boolean): void {
  const label = node.attributes.label;
  if (label && isHtmlId(node.attributes, "label", label) && /\bport\s*=/i.test(label)) {
    const box = htmlLabel(label, node.attributes, node.ports);
    box.render(node.x - box.width / 2, node.y - box.height / 2);
    return;
  }
  if (!["record", "Mrecord"].includes(node.attributes.shape ?? "")) return;
  const walk = (
    fields: RecordField[],
    x: number,
    y: number,
    w: number,
    h: number,
    horizontal: boolean
  ) => {
    fields.forEach((field, i) => {
      const width = horizontal ? w / fields.length : w;
      const height = horizontal ? h : h / fields.length;
      const left = x + (horizontal ? i * width : 0);
      const top = y + (horizontal ? 0 : i * height);
      if (field.port !== undefined)
        node.ports[field.port] = { x: left + width / 2, y: top + height / 2, width, height };
      if (field.children) walk(field.children, left, top, width, height, !horizontal);
    });
  };
  walk(
    recordFields(node.attributes.label ?? node.id),
    node.x - node.width / 2,
    node.y - node.height / 2,
    node.width,
    node.height,
    horizontal
  );
}

export function layoutGraph(graph: DotGraph, options: LayoutOptions = {}): GraphLayout {
  const { checkBudget } = options;
  checkBudget?.();
  const model = resolveGraph(graph, options);
  expandLabels(graph, model, options);
  if (model.attributes.layout === "patchwork") return patchwork(graph, model, options);
  const positioned = options.positions !== undefined;
  const attributes = model.attributes;
  const rankdir = attributes.rankdir ?? "TB";
  const horizontal = rankdir === "LR" || rankdir === "RL";
  const nodes: LayoutNode[] = model.nodes.map((n) => {
    checkBudget?.();
    const attrs = n.attributes;
    const [width, height] = nodeSize(n.id, attrs, !horizontal);
    return { id: n.id, attributes: attrs, width, height, x: 0, y: 0, rank: 0, ports: Object.create(null) };
  });
  const index = new Map(nodes.map((n, i) => [n.id, i]));
  const parent = nodes.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!;
      i = parent[i]!;
    }
    return i;
  };
  for (const group of model.ranks)
    for (const id of group.nodes.slice(1))
      parent[find(index.get(id)!)] = find(index.get(group.nodes[0]!)!);
  const representatives = [...new Set(parent.map((_, i) => find(i)))];
  const groupIndex = new Map(representatives.map((r, i) => [r, i]));
  const groupOf = nodes.map((_, i) => groupIndex.get(find(i))!);
  const edgeAttributes = model.edges.map((e) => e.attributes);
  const labelSizes = edgeAttributes.map((a) => {
    checkBudget?.();
    return labelSize(a);
  });
  const originalArcs: Arc[] = model.edges.flatMap((e, i) => {
    const from = groupOf[index.get(e.tail.id)!]!;
    const to = groupOf[index.get(e.head.id)!]!;
    if (from === to || edgeAttributes[i]!.constraint === "false") return [];
    return [
      {
        from,
        to,
        minlen: Math.max(1, Math.round(numeric(edgeAttributes[i]!.minlen, 1))),
        weight: numeric(edgeAttributes[i]!.weight, 1)
      }
    ];
  });
  let order = feedbackOrder(representatives.length, originalArcs, checkBudget);
  const minGroups = new Set<number>();
  const maxGroups = new Set<number>();
  for (const group of model.ranks) {
    const target =
      group.rank === "min" || group.rank === "source"
        ? minGroups
        : group.rank === "max" || group.rank === "sink"
          ? maxGroups
          : undefined;
    if (target) for (const id of group.nodes) target.add(groupOf[index.get(id)!]!);
  }
  order = [
    ...order.filter((v) => minGroups.has(v)),
    ...order.filter((v) => !minGroups.has(v) && !maxGroups.has(v)),
    ...order.filter((v) => !minGroups.has(v) && maxGroups.has(v))
  ];
  const ordinal = new Map(order.map((v, i) => [v, i]));
  const arcs = originalArcs.map((e) =>
    ordinal.get(e.from)! < ordinal.get(e.to)! ? { ...e } : { ...e, from: e.to, to: e.from }
  );
  // Extremal rank sets constrain every other component, including disconnected nodes.
  for (const min of minGroups)
    for (let v = 0; v < representatives.length; v++)
      if (v !== min && !minGroups.has(v)) arcs.push({ from: min, to: v, minlen: 1, weight: 0 });
  for (const max of maxGroups)
    for (let v = 0; v < representatives.length; v++)
      if (v !== max && !maxGroups.has(v)) arcs.push({ from: v, to: max, minlen: 1, weight: 0 });
  const ranks = assignRanks(representatives.length, arcs, order, checkBudget);
  const rankScale = labelSizes.some((size) => size.height) ? 2 : 1;
  const vertices: Vertex[] = nodes.map((n, i) => ({
    rank: (ranks[groupOf[i]!] ?? 0) * rankScale,
    width: horizontal ? n.height : n.width,
    height: horizontal ? n.width : n.height,
    x: 0,
    y: 0,
    order: 0
  }));
  for (const [i, edge] of model.edges.entries()) {
    if (edge.tail.id === edge.head.id)
      vertices[index.get(edge.tail.id)!]!.width +=
        2 * (48 + (horizontal ? labelSizes[i]!.height : labelSizes[i]!.width));
  }
  const segments: Arc[] = [];
  const routes: number[][] = [];
  const labelVertices = new Map<number, number>();
  model.edges.forEach((e, i) => {
    let from = index.get(e.tail.id)!;
    let to = index.get(e.head.id)!;
    const reverse = vertices[from]!.rank > vertices[to]!.rank;
    if (reverse) [from, to] = [to, from];
    const route = [from];
    for (let rank = vertices[from]!.rank + 1; rank < vertices[to]!.rank; rank++) {
      checkBudget?.();
      const size = labelSizes[i]!;
      const labeled =
        size.height > 0 && rank === Math.floor((vertices[from]!.rank + vertices[to]!.rank) / 2);
      if (labeled) labelVertices.set(i, vertices.length);
      route.push(vertices.length);
      vertices.push({
        rank,
        width: labeled ? ((horizontal ? size.height : size.width) + 6) * 2 : 0,
        height: labeled ? (horizontal ? size.width : size.height) : 0,
        x: 0,
        y: 0,
        order: 0
      });
    }
    route.push(to);
    for (let j = 1; j < route.length; j++)
      if (vertices[route[j - 1]!]!.rank !== vertices[route[j]!]!.rank)
        segments.push({
          from: route[j - 1]!,
          to: route[j]!,
          minlen: 1,
          weight: numeric(edgeAttributes[i]!.weight, 1)
        });
    routes.push(reverse ? route.reverse() : route);
  });
  const layers: number[][] = Array.from(
    { length: Math.max(...vertices.map((v) => v.rank), 0) + 1 },
    () => []
  );
  vertices.forEach((v, i) => layers[v.rank]!.push(i));
  const clusterOf = new Map<string, number>();
  model.clusters.forEach((c, i) => c.nodes.forEach((id) => clusterOf.set(id, i)));
  for (const layer of layers)
    layer.sort(
      (a, b) =>
        (clusterOf.get(nodes[a]?.id ?? "") ?? -1) - (clusterOf.get(nodes[b]?.id ?? "") ?? -1)
    );
  minimizeCrossings(layers, vertices, segments, checkBudget);
  assignCoordinates(
    layers,
    vertices,
    segments,
    finite(numeric(attributes.nodesep, 0.25) * 72),
    finite((numeric(attributes.ranksep?.split(" ")[0], 0.5) * 72) / rankScale + (rankScale === 2 ? 12 : 0)),
    checkBudget
  );
  const maxY = Math.max(...vertices.map((v) => v.y), 0);
  const transform = (p: Point): Point => {
    const y = rankdir === "BT" || rankdir === "RL" ? maxY - p.y : p.y;
    return horizontal ? { x: y, y: p.x } : { x: p.x, y };
  };
  nodes.forEach((n, i) => {
    Object.assign(n, options.positions?.[i] ?? transform(vertices[i]!));
    finite(n.x);
    finite(n.y);
    n.rank = vertices[i]!.rank;
  });
  if (positioned) labelVertices.clear();
  const clusters: LayoutCluster[] = [];
  const frames = new Map<LayoutCluster, LayoutCluster[]>();
  // Pack complete child frames before enclosing them in their parent. Moving a
  // frame moves its contents together, so separation cannot split a cluster.
  const separate = (members: LayoutNode[], children: LayoutCluster[]) => {
    if (positioned || !children.length) return;
    const contained = new Set(children.flatMap(c => c.nodes));
    const items = [
      ...children.map(c => ({
        x: c.x, y: c.y, width: c.width, height: c.height,
        points: [...c.nodes.map(id => nodes[index.get(id)!]!), ...frames.get(c)!]
      })),
      ...members.filter(n => !contained.has(n.id)).map(n => ({
        x: n.x - n.width / 2, y: n.y - n.height / 2,
        width: n.width, height: n.height, points: [n]
      }))
    ];
    const axis = horizontal ? "y" : "x";
    const size = horizontal ? "height" : "width";
    const rankAxis = horizontal ? "x" : "y";
    const rankSize = horizontal ? "width" : "height";
    items.sort((a, b) => a[axis] - b[axis]);
    for (let i = 0; i < items.length; i++) {
      const item = items[i]!;
      const start = item[axis];
      for (let j = 0; j < i; j++) {
        checkBudget?.();
        const previous = items[j]!;
        if (item[rankAxis] < previous[rankAxis] + previous[rankSize] &&
            item[rankAxis] + item[rankSize] > previous[rankAxis] &&
            item[axis] < previous[axis] + previous[size])
          item[axis] = finite(previous[axis] + previous[size] + 8);
      }
      const shift = item[axis] - start;
      if (shift) for (const point of item.points) {
        checkBudget?.();
        point[axis] = finite(point[axis] + shift);
      }
    }
  };
  // The model lists descendants before their parents.
  for (const c of model.clusters) {
    checkBudget?.();
    const members = c.nodes.map((id) => nodes[index.get(id)!]!);
    const children = clusters.filter(child => child.parent === c.id);
    separate(members, children);
    const margin = numeric(c.attributes.margin, 8);
    const label = labelSize(c.attributes);
    const header = c.attributes.label ? label.height + 12 : 0;
    const x = (members.length ? Math.min(...members.map((n) => n.x - n.width / 2)) : 0) - margin;
    const y =
      (members.length ? Math.min(...members.map((n) => n.y - n.height / 2)) : 0) -
      margin -
      header;
    const right =
      Math.max(...members.map((n) => n.x + n.width / 2), x + label.width + margin) + margin;
    const bottom = Math.max(...members.map((n) => n.y + n.height / 2), y) + margin;
    const cluster = { ...c, x: finite(x), y: finite(y), width: finite(right - x), height: finite(bottom - y) };
    for (const child of children) {
      const right = Math.max(cluster.x + cluster.width, child.x + child.width + 8);
      const bottom = Math.max(cluster.y + cluster.height, child.y + child.height + 8);
      cluster.x = Math.min(cluster.x, child.x - 8);
      cluster.y = Math.min(cluster.y, child.y - 8 - header);
      cluster.width = finite(right - cluster.x);
      cluster.height = finite(bottom - cluster.y);
    }
    clusters.push(cluster);
    frames.set(cluster, [cluster, ...children.flatMap(child => frames.get(child)!)]);
  }
  separate(nodes, clusters.filter(c => !c.parent));
  nodes.forEach((node, i) => {
    // Route endpoints must use the same shifted coordinates as nodes and ports.
    vertices[i]!.x = horizontal ? node.y : node.x;
    ports(node, !horizontal);
  });
  const splines = attributes.splines ?? "true";
  const parallels = new Map<string, number>();
  const edges: LayoutEdge[] = model.edges.map((e, i) => {
    checkBudget?.();
    for (const end of ["tail", "head"] as const) {
      const value = e.attributes[`${end}port`];
      if (value === undefined) continue;
      const [port = "", compass] = value.split(":");
      e[end] = {
        id: e[end].id,
        ...(compass !== undefined
          ? { port, compass }
          : ["n", "ne", "e", "se", "s", "sw", "w", "nw", "c", "_"].includes(port)
            ? { compass: port }
            : { port })
      };
    }
    const tail = nodes[index.get(e.tail.id)!]!;
    const head = nodes[index.get(e.head.id)!]!;
    // A field named "c" (or any compass name) takes precedence over the compass.
    for (const [ref, node] of [[e.tail, tail], [e.head, head]] as const) {
      if (ref.port === undefined && ref.compass && node.ports[ref.compass]) {
        ref.port = ref.compass;
        delete ref.compass;
      }
    }
    const labelVertex = labelVertices.get(i);
    let points: Point[] = positioned
      ? [tail, head]
      : routes[i]!.map((v) => transform(vertices[v]!));
    if (labelVertex !== undefined && splines !== "line" && splines !== "false") {
      const middle = routes[i]!.indexOf(labelVertex);
      const center = points[middle]!;
      const clearance = (horizontal ? labelSizes[i]!.width : labelSizes[i]!.height) / 2 + 12;
      const direction =
        (horizontal ? points.at(-1)!.x - points[0]!.x : points.at(-1)!.y - points[0]!.y) > 0
          ? 1
          : -1;
      const before = {
        x: center.x - (horizontal ? clearance * direction : 0),
        y: center.y - (horizontal ? 0 : clearance * direction)
      };
      const after = {
        x: center.x + (horizontal ? clearance * direction : 0),
        y: center.y + (horizontal ? 0 : clearance * direction)
      };
      points.splice(middle, 1, before, before, center, after, after);
      // Leave the node's rank before turning sideways into the label lane.
      // Otherwise a wide fan-out can run through a neighboring node.
      const axis = horizontal ? "x" : "y";
      const departure = { x: tail.x, y: tail.y };
      const arrival = { x: head.x, y: head.y };
      departure[axis] += direction * ((horizontal ? tail.width : tail.height) / 2 + 6);
      arrival[axis] -= direction * ((horizontal ? head.width : head.height) / 2 + 6);
      // Separate labeled lanes on opposite sides of the same box face.
      const cross = horizontal ? "y" : "x";
      for (const [node, point, ref] of [[tail, departure, e.tail], [head, arrival, e.head]] as const) {
        if (ref.port || ref.compass || !["box", "rect", "rectangle"].includes(node.attributes.shape ?? "")) continue;
        const offset = (horizontal ? node.height : node.width) / 4;
        point[cross] += Math.max(-offset, Math.min(offset, center[cross] - node[cross]));
      }
      points.splice(1, 0, departure, departure);
      points.splice(points.length - 1, 0, arrival, arrival);
    }
    const key = JSON.stringify(positioned ? [e.tail.id, e.head.id].sort() : [e.tail.id, e.head.id]);
    const parallel = parallels.get(key) ?? 0;
    parallels.set(key, parallel + 1);
    if (tail === head) {
      const offset = 32 + parallel * 12;
      const start = horizontal
        ? { x: tail.x - tail.width / 4, y: tail.y - tail.height / 2 }
        : { x: tail.x + tail.width / 2, y: tail.y - tail.height / 4 };
      const end = horizontal
        ? { x: tail.x + tail.width / 4, y: tail.y - tail.height / 2 }
        : { x: tail.x + tail.width / 2, y: tail.y + tail.height / 4 };
      points = [
        start,
        { x: start.x + (horizontal ? 0 : offset), y: start.y - (horizontal ? offset : 0) },
        { x: end.x + (horizontal ? 0 : offset), y: end.y - (horizontal ? offset : 0) },
        end
      ];
      points[0] = boundary(tail, points[1]!, e.tail, e.attributes.tailclip);
      points[points.length - 1] = boundary(tail, points.at(-2)!, e.head, e.attributes.headclip);
      if (splines === "ortho") {
        const axis = horizontal ? "x" : "y";
        points[1]![axis] = points[0]![axis];
        points[2]![axis] = points[3]![axis];
      }
    } else {
      if (positioned && parallel) {
        const dx = head.x - tail.x,
          dy = head.y - tail.y;
        const length = Math.hypot(dx, dy) || 1;
        const offset = parallel * 16 * (tail.id < head.id ? 1 : -1);
        points.splice(1, 0, {
          x: (tail.x + head.x) / 2 - (dy / length) * offset,
          y: (tail.y + head.y) / 2 + (dx / length) * offset
        });
      } else if (!positioned && tail.rank === head.rank) {
        const offset = 30 + parallel * 12;
        points = [
          tail,
          horizontal
            ? { x: tail.x - tail.width / 2 - offset, y: tail.y }
            : { x: tail.x, y: tail.y - tail.height / 2 - offset },
          horizontal
            ? { x: head.x - head.width / 2 - offset, y: head.y }
            : { x: head.x, y: head.y - head.height / 2 - offset },
          head
        ];
      } else if (points.length === 2 && parallel)
        points.splice(1, 0, {
          x: (tail.x + head.x) / 2 + (horizontal ? 0 : parallel * 16),
          y: (tail.y + head.y) / 2 + (horizontal ? parallel * 16 : 0)
        });
      points[0] = boundary(tail, points[1]!, e.tail, e.attributes.tailclip);
      points[points.length - 1] = boundary(head, points.at(-2)!, e.head, e.attributes.headclip);
    }
    for (const [ref, node, start] of [[e.tail, tail, true], [e.head, head, false]] as const) {
      if (!ref.port || (ref.compass && ref.compass !== "_")) continue;
      const field = node.ports[ref.port];
      if (!field) continue;
      const tip: Point = start ? points[0]! : points.at(-1)!;
      const next: Point = start ? points[1]! : points.at(-2)!;
      const axis = Math.abs(tip.x - field.x) >= field.width / 2 - 1e-6 ? "x" : "y";
      const sign = Math.sign(tip[axis] - field[axis]);
      if (!sign || sign * (next[axis] - tip[axis]) > 0) continue;
      const bend = { ...tip };
      bend[axis] += sign * 18;
      const corner = { x: next.x, y: next.y };
      corner[axis] = bend[axis];
      points.splice(start ? 1 : points.length - 1, 0, ...(start ? [bend, corner] : [corner, bend]));
    }
    if (tail !== head && (splines === "line" || splines === "false"))
      points = [points[0]!, points.at(-1)!];
    if (splines === "ortho" && tail !== head) {
      const orthogonal: Point[] = [points[0]!];
      for (let j = 1; j < points.length; j++) {
        const a = points[j - 1]!;
        const b = points[j]!;
        if (horizontal)
          orthogonal.push({ x: (a.x + b.x) / 2, y: a.y }, { x: (a.x + b.x) / 2, y: b.y });
        else orthogonal.push({ x: a.x, y: (a.y + b.y) / 2 }, { x: b.x, y: (a.y + b.y) / 2 });
        orthogonal.push(b);
      }
      points = orthogonal;
    }
    return {
      ...e,
      attributes: edgeAttributes[i]!,
      reversed: !positioned && tail.rank > head.rank,
      points,
      path: "",
      label:
        labelVertex !== undefined
          ? transform({
              x:
                vertices[labelVertex]!.x +
                (horizontal ? -1 : 1) *
                  ((horizontal ? labelSizes[i]!.height : labelSizes[i]!.width) / 2 + 6),
              y: vertices[labelVertex]!.y
            })
          : points[Math.floor(points.length / 2)]!
    };
  });
  // Labels occupy real space: try the middle of each route segment, on either
  // side, and move out only when a node or an earlier label blocks that space.
  const clusterFrames = clusters.flatMap(c => [
    { x: c.x + c.width / 2, y: c.y, width: c.width, height: 0 },
    { x: c.x + c.width / 2, y: c.y + c.height, width: c.width, height: 0 },
    { x: c.x, y: c.y + c.height / 2, width: 0, height: c.height },
    { x: c.x + c.width, y: c.y + c.height / 2, width: 0, height: c.height }
  ]);
  const compoundLabels = new Set(edges.flatMap((edge, i) =>
    (attributes.compound === "true" || attributes.compound === "1") &&
    (edge.attributes.lhead || edge.attributes.ltail) && edge.attributes.label &&
    clusterFrames.some(box =>
      Math.abs(box.x - edge.label.x) < (box.width + labelSizes[i]!.width) / 2 + 6 &&
      Math.abs(box.y - edge.label.y) < (box.height + labelSizes[i]!.height) / 2 + 6
    ) ? [i] : []
  ));
  const occupied = nodes.map((n) => ({ x: n.x, y: n.y, width: n.width, height: n.height }));
  for (const [i, edge] of edges.entries()) {
    if (labelVertices.has(i) && splines !== "line" && splines !== "false" && !compoundLabels.has(i))
      occupied.push({ ...edge.label, ...labelSizes[i]! });
  }
  edges.forEach((edge, i) => {
    if (!edge.attributes.label || edge.attributes.style?.includes("invis")) return;
    const size = labelSizes[i]!;
    if (labelVertices.has(i) && splines !== "line" && splines !== "false" && !compoundLabels.has(i)) {
      return;
    }
    const obstacles = compoundLabels.has(i) ? [...occupied, ...clusterFrames] : occupied;
    const segments = edge.points
      .slice(1)
      .map((b, j) => {
        const a = edge.points[j]!;
        return { a, b, length: Math.hypot(b.x - a.x, b.y - a.y) };
      })
      .sort((a, b) => b.length - a.length);
    let placed = false;
    for (let step = 0; step <= obstacles.length && !placed; step++) {
      checkBudget?.();
      for (const { a, b } of segments) {
        const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
        const nx = (b.y - a.y) / length,
          ny = -(b.x - a.x) / length;
        const offset =
          Math.abs(nx) * (size.width / 2 + 6) + Math.abs(ny) * (size.height / 2 + 6) + 2;
        for (const side of [1, -1]) {
          const distance = side * (offset + step * (offset * 2 + 6));
          const candidate = {
            x: (a.x + b.x) / 2 + nx * distance,
            y: (a.y + b.y) / 2 + ny * distance,
            ...size
          };
          if (
            obstacles.some(
              (box) =>
                Math.abs(box.x - candidate.x) < (box.width + size.width) / 2 + 6 &&
                Math.abs(box.y - candidate.y) < (box.height + size.height) / 2 + 6
            )
          )
            continue;
          if (
            edges.some((other) =>
              other.points.slice(1).some((end, j) => {
                const start = other.points[j]!;
                let low = 0,
                  high = 1;
                for (const axis of ["x", "y"] as const) {
                  const radius = (axis === "x" ? size.width : size.height) / 2 + 6;
                  const delta = end[axis] - start[axis];
                  const offset = candidate[axis] - start[axis];
                  if (!delta) {
                    if (Math.abs(offset) > radius) return false;
                  } else {
                    const a = (offset - radius) / delta,
                      b = (offset + radius) / delta;
                    low = Math.max(low, Math.min(a, b));
                    high = Math.min(high, Math.max(a, b));
                  }
                }
                return low <= high;
              })
            )
          )
            continue;
          edge.label = { x: candidate.x, y: candidate.y };
          occupied.push(candidate);
          placed = true;
          break;
        }
        if (placed) break;
      }
    }
  });
  const [mx, my] = pair(attributes.margin, 0);
  const [px, py] = pair(attributes.pad, 0.0555);
  const all = [
    ...nodes.flatMap((n) => [
      { x: n.x - n.width / 2, y: n.y - n.height / 2 },
      { x: n.x + n.width / 2, y: n.y + n.height / 2 }
    ]),
    ...clusters.flatMap((c) => [
      { x: c.x, y: c.y },
      { x: c.x + c.width, y: c.y + c.height }
    ]),
    ...edges.flatMap((e) => e.points),
    ...edges.flatMap((e, i) =>
      e.attributes.label && !e.attributes.style?.includes("invis")
        ? [
            { x: e.label.x - labelSizes[i]!.width / 2, y: e.label.y - labelSizes[i]!.height / 2 },
            { x: e.label.x + labelSizes[i]!.width / 2, y: e.label.y + labelSizes[i]!.height / 2 }
          ]
        : []
    )
  ];
  const minX = Math.min(...all.map((p) => p.x), 0);
  const minY = Math.min(...all.map((p) => p.y), 0);
  const maxX = Math.max(...all.map((p) => p.x), 0);
  const maxExtentY = Math.max(...all.map((p) => p.y), 0);
  const dx = finite((mx + px) * 72 - minX);
  const dy = finite((my + py) * 72 - minY);
  for (const n of nodes) {
    n.x += dx;
    n.y += dy;
    for (const p of Object.values(n.ports)) {
      p.x += dx;
      p.y += dy;
    }
  }
  for (const c of clusters) {
    c.x += dx;
    c.y += dy;
  }
  const graphLabel =
    attributes.label !== undefined && isHtmlId(attributes, "label", attributes.label)
      ? htmlLabel(attributes.label, attributes)
      : undefined;
  const labelHeight = graphLabel
    ? graphLabel.height + 12
    : attributes.label
      ? numeric(attributes.fontsize, 14) * 1.2 + 12
      : 0;
  const labelWidth =
    graphLabel?.width ??
    Math.max(
      ...labelLines(attributes.label ?? "").map((line) =>
        textWidth(line, numeric(attributes.fontsize, 14, 1), attributes.fontname)
      ),
      0
    );
  let width = finite(Math.max(1, maxX - minX + (mx + px) * 144, labelWidth + (mx + px) * 144));
  let height = finite(Math.max(1, maxExtentY - minY + (my + py) * 144 + labelHeight));
  const [sizeX, sizeY] = pair(attributes.size?.split("!")[0], 0);
  const ratio =
    attributes.ratio === "fill" && sizeX > 0 && sizeY > 0
      ? sizeY / sizeX
      : numeric(attributes.ratio, 0);
  let sx = ratio > 0 ? Math.max(1, height / width / ratio) : 1;
  let sy = ratio > 0 ? Math.max(1, (width * ratio) / height) : 1;
  if (attributes.ratio === "fill" && sizeX > 0 && sizeY > 0) {
    sx = (sizeX * 72) / width;
    sy = (sizeY * 72) / height;
    const minimum = Math.min(1, sx, sy);
    sx /= minimum;
    sy /= minimum;
  }
  if (attributes.ratio === "expand" && sizeX * 72 > width && sizeY * 72 > height)
    sx = sy = Math.min((sizeX * 72) / width, (sizeY * 72) / height);
  width = finite(width * sx);
  height = finite(height * sy);
  for (const n of nodes) {
    for (const p of Object.values(n.ports)) {
      p.x = finite(p.x + n.x * (sx - 1));
      p.y = finite(p.y + n.y * (sy - 1));
    }
    n.x = finite(n.x * sx);
    n.y = finite(n.y * sy);
  }
  for (const c of clusters) {
    c.x = finite(c.x * sx);
    c.y = finite(c.y * sy);
    c.width = finite(c.width * sx);
    c.height = finite(c.height * sy);
  }
  for (const e of edges) {
    checkBudget?.();
    e.points = e.points.map((p) => ({ x: finite((p.x + dx) * sx), y: finite((p.y + dy) * sy) }));
    e.label = { x: finite((e.label.x + dx) * sx), y: finite((e.label.y + dy) * sy) };
    if (sx !== 1 || sy !== 1) {
      e.points[0] = boundary(nodes[index.get(e.tail.id)!]!, e.points[1]!, e.tail, e.attributes.tailclip);
      e.points[e.points.length - 1] = boundary(
        nodes[index.get(e.head.id)!]!,
        e.points.at(-2)!,
        e.head,
        e.attributes.headclip
      );
    }
    if (attributes.compound === "true" || attributes.compound === "1") {
      for (const [name, ref, other, reverse] of [
        [e.attributes.ltail, e.tail, e.head, false],
        [e.attributes.lhead, e.head, e.tail, true]
      ] as const) {
        const c = clusters.find((c) => c.id === name);
        if (!c || !c.nodes.includes(ref.id) || c.nodes.includes(other.id)) continue;
        if (reverse) e.points.reverse();
        const inside = (p: Point) =>
          p.x >= c.x && p.x <= c.x + c.width && p.y >= c.y && p.y <= c.y + c.height;
        const outside = e.points.findIndex((p) => !inside(p));
        if (outside > 0) {
          const a = e.points[outside - 1]!,
            b = e.points[outside]!;
          const vx = b.x - a.x,
            vy = b.y - a.y;
          const t = Math.min(
            vx > 0 ? (c.x + c.width - a.x) / vx : vx < 0 ? (c.x - a.x) / vx : Infinity,
            vy > 0 ? (c.y + c.height - a.y) / vy : vy < 0 ? (c.y - a.y) / vy : Infinity
          );
          e.points.splice(0, outside, { x: a.x + vx * t, y: a.y + vy * t });
        }
        if (reverse) e.points.reverse();
      }
    }
    e.endpointLabels = endpointLabels(e, horizontal, splines);
  }
  // Place external labels after final routing and scaling, then extend the canvas.
  // Label bounds must not change node spacing or endpoint distances.
  const labels: ExternalLabel[] = edges.flatMap((e) => e.endpointLabels ?? []);
  labels.push(...placeExternalLabels(
    nodes,
    edges,
    [...nodes, ...labels, ...edges.flatMap((edge, i) => edge.attributes.label
      ? [{ ...edge.label, ...labelSizes[i]! }] : [])],
    options.maxOutputBytes ?? 16777216
  ));
  const left = Math.min(0, ...labels.map((l) => finite(l.x - l.width / 2 - (mx + px) * 72)));
  const top = Math.min(0, ...labels.map((l) => finite(l.y - l.height / 2 - (my + py) * 72)));
  width = finite(Math.max(width, ...labels.map((l) => finite(l.x + l.width / 2 + (mx + px) * 72))) - left);
  height = finite(Math.max(height, ...labels.map((l) => finite(l.y + l.height / 2 + (my + py) * 72 + labelHeight))) - top);
  if (left || top) {
    const points = new Set<Point>([
      ...nodes, ...nodes.flatMap((n) => Object.values(n.ports)), ...clusters,
      ...edges.flatMap((e) => [...e.points, e.label]), ...labels
    ]);
    for (const p of points) {
      p.x = finite(p.x - left);
      p.y = finite(p.y - top);
    }
  }
  for (const e of edges) {
    checkBudget?.();
    e.path =
      splines === "none" || splines === ""
        ? ""
        : splines === "true" || splines === "spline" || splines === "curved"
          ? splinePath(e.points, horizontal)
          : e.points.map((p, i) => `${i ? "L" : "M"}${xy(p)}`).join("");
  }
  return {
    ...(graph.id !== undefined ? { id: graph.id } : {}),
    directed: graph.directed,
    strict: graph.strict,
    attributes,
    nodes,
    edges,
    clusters,
    width,
    height
  };
}

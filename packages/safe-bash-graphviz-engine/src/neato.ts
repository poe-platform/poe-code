import type { GraphLayout } from "@poe-code/graphviz-ast";
import { UsageError, type GraphvizLimits } from "./index.js";

/** Bounded stress layout in points; DOT input positions and lengths are inches. */
export function neatoPositions(
  graph: GraphLayout,
  limits: GraphvizLimits,
  noLayout = 0,
  inputScale = 1
) {
  const { nodes, edges, attributes } = graph;
  const n = nodes.length;
  const start = noLayout ? "self" : (attributes.start ?? "regular");
  const style = ["regular", "random", "self"].find((value) => start.startsWith(value));
  const seedText = style ? start.slice(style.length) : start;
  let seed = seedText ? Number(seedText) : 1;
  if (!Number.isSafeInteger(seed) || (!style && !seedText))
    throw new UsageError(`unsupported neato start: ${start}`);
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const pinned: boolean[] = [];
  const radius = Math.max(72, n * 18);
  const positions = nodes.map((node, i) => {
    const pos = node.attributes.pos;
    pinned[i] =
      pos !== undefined && (pos.endsWith("!") || ["true", "1"].includes(node.attributes.pin ?? ""));
    if (pos !== undefined) {
      const parts = (pos.endsWith("!") ? pos.slice(0, -1) : pos).split(",");
      const x = Number(parts[0]) * (noLayout ? 1 : 72 / inputScale),
        y = -Number(parts[1]) * (noLayout ? 1 : 72 / inputScale);
      if (
        parts.length !== 2 ||
        parts.some((part) => !part.trim()) ||
        !Number.isFinite(x) ||
        !Number.isFinite(y)
      )
        throw new UsageError(`invalid neato pos for ${node.id}`);
      return { x, y };
    }
    if (style === "self") throw new UsageError(`neato start=self requires pos for ${node.id}`);
    const angle = 2 * Math.PI * (style === "regular" ? i / n : random());
    return { x: radius * Math.cos(angle), y: radius * Math.sin(angle) };
  });
  if (noLayout)
    return {
      positions,
      preserve: noLayout === 2 || !["false", "0"].includes(attributes.overlap ?? "true")
    };
  const mode = attributes.mode ?? "major";
  const model = attributes.model ?? "shortpath";
  if (!["major", "KK"].includes(mode)) throw new UsageError(`unsupported neato mode: ${mode}`);
  if (!["shortpath", "subset", "circuit"].includes(model))
    throw new UsageError(`unsupported neato model: ${model}`);
  const iterations = Number(attributes.maxiter ?? 200);
  if (!Number.isSafeInteger(iterations) || iterations < 0)
    throw new UsageError("invalid neato maxiter");
  const cost = 6 * n ** 3 + iterations * Math.max(1, n ** 2);
  if (!Number.isSafeInteger(cost) || cost > limits.maxLayoutCost)
    throw new UsageError("graph layout cost limit exceeded");
  const indices = new Map(nodes.map((node, i) => [node.id, i]));
  const distances = nodes.map((_, i) => nodes.map((__, j) => (i === j ? 0 : Infinity)));
  const neighbors = nodes.map(() => new Set<number>());
  for (const edge of edges) {
    const a = indices.get(edge.tail.id)!,
      b = indices.get(edge.head.id)!;
    if (a !== b) {
      neighbors[a]!.add(b);
      neighbors[b]!.add(a);
    }
  }
  for (const edge of edges) {
    const a = indices.get(edge.tail.id)!,
      b = indices.get(edge.head.id)!;
    if (a === b) continue;
    let length = Number(edge.attributes.len ?? 1) * 72;
    if (!(length > 0) || !Number.isFinite(length)) throw new UsageError("invalid neato len");
    if (model === "subset") {
      // The subset model uses the symmetric difference of adjacent neighborhoods.
      length =
        72 *
        [...neighbors[a]!, ...neighbors[b]!].filter(
          (id) => !(neighbors[a]!.has(id) && neighbors[b]!.has(id))
        ).length;
    }
    distances[a]![b] = distances[b]![a] = Math.min(distances[a]![b]!, length);
  }
  const adjacency = distances.map((row) => [...row]);
  for (let k = 0; k < n; k++)
    for (let i = 0; i < n; i++)
      for (let j = 0; j < n; j++)
        distances[i]![j] = Math.min(distances[i]![j]!, distances[i]![k]! + distances[k]![j]!);
  if (model === "circuit") {
    // Effective resistance: invert each component's grounded conductance Laplacian.
    const visited = new Set<number>();
    for (let root = 0; root < n; root++) {
      if (visited.has(root)) continue;
      const component = nodes.flatMap((_, i) => (Number.isFinite(distances[root]![i]) ? [i] : []));
      component.forEach((i) => visited.add(i));
      const free = component.slice(1),
        size = free.length;
      const matrix = free.map((a, i) => [
        ...free.map((b) =>
          a === b
            ? component.reduce((sum, c) => sum + (c === a ? 0 : 1 / adjacency[a]![c]!), 0)
            : -1 / adjacency[a]![b]!
        ),
        ...free.map((_, j) => (i === j ? 1 : 0))
      ]);
      for (let k = 0; k < size; k++) {
        const pivot = matrix[k]![k]!;
        for (let j = 0; j < 2 * size; j++) matrix[k]![j] = matrix[k]![j]! / pivot;
        for (let i = 0; i < size; i++) {
          if (i === k) continue;
          const factor = matrix[i]![k]!;
          for (let j = 0; j < 2 * size; j++)
            matrix[i]![j] = matrix[i]![j]! - factor * matrix[k]![j]!;
        }
      }
      const inverse = (i: number, j: number) => (i < 0 || j < 0 ? 0 : matrix[i]![size + j]!);
      for (let i = 0; i < component.length; i++)
        for (let j = i + 1; j < component.length; j++) {
          const resistance =
            inverse(i - 1, i - 1) + inverse(j - 1, j - 1) - 2 * inverse(i - 1, j - 1);
          if (!(resistance > 0) || !Number.isFinite(resistance))
            throw new UsageError("invalid neato circuit distances");
          distances[component[i]!]![component[j]!] = distances[component[j]!]![component[i]!] =
            resistance;
        }
    }
  }
  for (let iteration = 0; iteration < iterations; iteration++) {
    let largest = 0,
      selected = -1;
    const next = positions.map((p, i) => {
      if (pinned[i]) return p;
      let x = 0,
        y = 0,
        weight = 0;
      for (let j = 0; j < n; j++) {
        if (i === j) continue;
        // Separate disconnected components too, including coincident input positions.
        const target = Number.isFinite(distances[i]![j]) ? distances[i]![j]! : radius * 2;
        const other = positions[j]!;
        let dx = p.x - other.x,
          dy = p.y - other.y;
        // Coincident input positions need a deterministic direction to separate.
        if (dx === 0 && dy === 0) {
          dx = i < j ? -1 : 1;
          dy = 0;
        }
        const length = Math.hypot(dx, dy),
          w = 1 / (target * target);
        x += w * (other.x + (target * dx) / length);
        y += w * (other.y + (target * dy) / length);
        weight += w;
      }
      if (!weight) return p;
      const candidate = { x: (p.x + x / weight) / 2, y: (p.y + y / weight) / 2 };
      const movement = Math.hypot(candidate.x - p.x, candidate.y - p.y);
      if (movement > largest) {
        largest = movement;
        selected = i;
      }
      return candidate;
    });
    if (mode === "KK") {
      // Kamada-Kawai relaxation moves the node with the largest remaining error.
      if (selected >= 0) positions[selected] = next[selected]!;
    } else {
      for (let i = 0; i < n; i++) positions[i] = next[i]!;
    }
    if (largest < 0.00001) break;
  }
  if (positions.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y)))
    throw new UsageError("non-finite neato layout");
  return { positions, preserve: pinned.some(Boolean) || iterations === 0 };
}

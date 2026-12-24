import type { GraphLayout, Point } from "@poe-code/graphviz-ast";
import { UsageError } from "./common.js";

/** Multilevel spring-electrical layout, independent of neato's distance stress. */
export function sfdpPositions(graph: GraphLayout, checkBudget?: () => void): Point[] {
  const { nodes, edges, attributes } = graph;
  const length = Number(attributes.K ?? 0.3) * 72;
  const power = Number(attributes.repulsiveforce ?? 1);
  const iterations = Number(attributes.maxiter ?? 200);
  const levels = Number(attributes.levels ?? 20);
  let seed = Number(attributes.start ?? 1);
  if (!(length > 0) || !Number.isFinite(length)) throw new UsageError("invalid sfdp K");
  if (!(power > 0) || !Number.isFinite(power)) throw new UsageError("invalid sfdp repulsiveforce");
  if (!Number.isSafeInteger(levels) || levels < 0) throw new UsageError("invalid sfdp levels");
  if (!Number.isSafeInteger(seed)) throw new UsageError("invalid sfdp start (use an integer seed)");
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const indices = new Map(nodes.map((node, i) => [node.id, i]));
  const neighbors = nodes.map(() => new Set<number>());
  for (const edge of edges) {
    checkBudget?.();
    const a = indices.get(edge.tail.id)!,
      b = indices.get(edge.head.id)!;
    if (a !== b) {
      neighbors[a]!.add(b);
      neighbors[b]!.add(a);
    }
  }
  const positions: Point[] = nodes.map(() => ({ x: 0, y: 0 }));
  const visited = new Set<number>();
  let left = 0;
  for (let root = 0; root < nodes.length; root++) {
    if (visited.has(root)) continue;
    const component = [root];
    visited.add(root);
    for (const a of component) {
      checkBudget?.();
      for (const b of neighbors[a]!)
        if (!visited.has(b)) {
          visited.add(b);
          component.push(b);
        }
    }
    const local = new Map(component.map((id, i) => [id, i]));
    const adjacency = component.map((id) => new Set([...neighbors[id]!].map((b) => local.get(b)!)));
    // Greedy edge matching halves connected regions. Coarse nodes are expanded
    // and relaxed at each finer level, avoiding all-pairs shortest-path matrices.
    const hierarchy = [adjacency];
    const parents: number[][] = [];
    while (hierarchy.length <= levels) {
      const current = hierarchy.at(-1)!;
      if (current.length <= 4) break;
      const parent = Array<number>(current.length).fill(-1);
      let count = 0;
      for (let a = 0; a < current.length; a++) {
        checkBudget?.();
        if (parent[a] !== -1) continue;
        parent[a] = count;
        for (const b of current[a]!)
          if (parent[b] === -1) {
            parent[b] = count;
            break;
          }
        count++;
      }
      const sizes = Array<number>(count).fill(0);
      for (const id of parent) sizes[id] = sizes[id]! + 1;
      // Every unmatched singleton touches a matched pair. Absorb it so each
      // coarse graph has at most half as many nodes, even for a large star.
      for (let a = 0; a < current.length; a++) {
        checkBudget?.();
        if (sizes[parent[a]!] === 1)
          for (const b of current[a]!)
            if (sizes[parent[b]!]! > 1) {
              parent[a] = parent[b]!;
              break;
            }
      }
      const compact = new Map<number, number>();
      for (let a = 0; a < parent.length; a++) {
        const id = parent[a]!;
        if (!compact.has(id)) compact.set(id, compact.size);
        parent[a] = compact.get(id)!;
      }
      count = compact.size;
      if (count >= current.length) break;
      const coarse = Array.from({ length: count }, () => new Set<number>());
      for (let a = 0; a < current.length; a++)
        for (const b of current[a]!) {
          checkBudget?.();
          if (parent[a] !== parent[b]) coarse[parent[a]!]!.add(parent[b]!);
        }
      parents.push(parent);
      hierarchy.push(coarse);
    }
    let points: Point[] = [];
    for (let level = hierarchy.length - 1; level >= 0; level--) {
      const adjacent = hierarchy[level]!;
      if (points.length) {
        const coarse = points;
        points = parents[level]!.map((parent) => {
          const angle = random() * Math.PI * 2;
          return {
            x: coarse[parent]!.x + length * 0.1 * Math.cos(angle),
            y: coarse[parent]!.y + length * 0.1 * Math.sin(angle)
          };
        });
      } else {
        points = adjacent.map((_, i) => {
          const angle = (2 * Math.PI * i) / adjacent.length + random() * 0.1;
          return { x: length * Math.cos(angle), y: length * Math.sin(angle) };
        });
      }
      let temperature = length;
      for (let iteration = 0; iteration < iterations; iteration++) {
        const forces = points.map(() => ({ x: 0, y: 0 }));
        // Exact electrical repulsion is bounded by admission's quadratic budget.
        for (let a = 0; a < points.length; a++)
          for (let b = 0; b < a; b++) {
            checkBudget?.();
            const dx = points[a]!.x - points[b]!.x,
              dy = points[a]!.y - points[b]!.y;
            const distance = Math.max(length * 0.000001, Math.hypot(dx, dy));
            const force = (length * Math.pow(length / distance, power)) / distance;
            forces[a]!.x += dx * force;
            forces[a]!.y += dy * force;
            forces[b]!.x -= dx * force;
            forces[b]!.y -= dy * force;
          }
        for (let a = 0; a < adjacent.length; a++)
          for (const b of adjacent[a]!) {
            checkBudget?.();
            if (a >= b) continue;
            const dx = points[a]!.x - points[b]!.x,
              dy = points[a]!.y - points[b]!.y;
            const force = Math.hypot(dx, dy) / length;
            forces[a]!.x -= dx * force;
            forces[a]!.y -= dy * force;
            forces[b]!.x += dx * force;
            forces[b]!.y += dy * force;
          }
        for (let a = 0; a < points.length; a++) {
          checkBudget?.();
          const force = forces[a]!,
            magnitude = Math.hypot(force.x, force.y);
          const step = magnitude ? Math.min(temperature, magnitude) / magnitude : 0;
          points[a]!.x += force.x * step;
          points[a]!.y += force.y * step;
        }
        temperature *= 0.95;
      }
    }
    if (points.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y)))
      throw new UsageError("non-finite sfdp layout");
    // Upstream allows overlapping nodes by default. Explicit overlap=false
    // uniformly expands each component, retaining its force-directed geometry.
    if (["false", "0"].includes(attributes.overlap ?? "true")) {
      let expansion = 1;
      for (let a = 0; a < points.length; a++)
        for (let b = 0; b < a; b++) {
          checkBudget?.();
          const dx = Math.abs(points[a]!.x - points[b]!.x),
            dy = Math.abs(points[a]!.y - points[b]!.y);
          expansion = Math.max(
            expansion,
            Math.min(
              dx
                ? ((nodes[component[a]!]!.width + nodes[component[b]!]!.width) / 2 + 8) / dx
                : Infinity,
              dy
                ? ((nodes[component[a]!]!.height + nodes[component[b]!]!.height) / 2 + 8) / dy
                : Infinity
            )
          );
        }
      for (const p of points) {
        p.x *= expansion;
        p.y *= expansion;
      }
    }
    const minX = Math.min(...points.map((p, i) => p.x - nodes[component[i]!]!.width / 2));
    const minY = Math.min(...points.map((p, i) => p.y - nodes[component[i]!]!.height / 2));
    let right = left;
    for (let i = 0; i < component.length; i++) {
      checkBudget?.();
      const id = component[i]!;
      positions[id] = { x: points[i]!.x - minX + left, y: points[i]!.y - minY };
      right = Math.max(right, positions[id]!.x + nodes[id]!.width / 2);
    }
    left = right + 8;
  }
  return positions;
}

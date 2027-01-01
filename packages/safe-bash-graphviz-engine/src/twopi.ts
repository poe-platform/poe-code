import type { GraphLayout, Point } from "@poe-code/graphviz-ast";
import { UsageError } from "./common.js";

/** Concentric breadth-first rings, with angular spans proportional to subtree leaves. */
export function twopiPositions(graph: GraphLayout, checkBudget?: () => void): Point[] {
  const { nodes, edges, attributes } = graph;
  const index = new Map(nodes.map((node, i) => [node.id, i]));
  const outgoing = nodes.map(() => new Map<number, boolean>());
  const incoming = nodes.map(() => new Map<number, boolean>());
  for (const edge of edges) {
    checkBudget?.();
    const tail = index.get(edge.tail.id)!, head = index.get(edge.head.id)!;
    if (tail === head) continue;
    const active = edge.attributes.weight !== "0";
    outgoing[tail]!.set(head, active || Boolean(outgoing[tail]!.get(head)));
    incoming[head]!.set(tail, active || Boolean(incoming[head]!.get(tail)));
  }
  // Cgraph visits outgoing neighbors in node order, then incoming neighbors.
  const neighbors = nodes.map((_, i) => [
    ...[...outgoing[i]!].sort(([a], [b]) => a - b),
    ...[...incoming[i]!].sort(([a], [b]) => a - b)
  ]);
  const positions = nodes.map(() => ({ x: 0, y: 0 }));
  const visited = new Set<number>();
  const distance = nodes.map(() => Infinity);
  const depth = nodes.map(() => -1);
  const children = nodes.map(() => [] as number[]);
  const leaves = nodes.map(() => 1);
  const span = nodes.map(() => 0);
  const angle = nodes.map(() => 0);
  const ranksep = attributes.ranksep?.split(/[:\s]+/).map(Number) ?? [1];
  const radii = [0];
  let step = attributes.ranksep === undefined ? 1 : 0;
  for (let i = 1; i <= nodes.length; i++) {
    checkBudget?.();
    const next = ranksep[i - 1];
    if (next !== undefined && next > 0 && Number.isFinite(next)) step = Math.max(0.02, next);
    if (step === 0 && ["false", "0"].includes(attributes.overlap ?? "true")) step = 0.02;
    radii.push(radii[i - 1]! + step * 72);
  }
  const scale = attributes.scale?.split(",").map(Number) ?? [1];
  const sx = Number.isFinite(scale[0]) && scale[0]! > 0 ? scale[0]! : 1;
  const sy = Number.isFinite(scale[1]) && scale[1]! > 0 ? scale[1]! : sx;
  let right = 0;
  for (let start = 0; start < nodes.length; start++) {
    checkBudget?.();
    if (visited.has(start)) continue;
    const component = [start];
    visited.add(start);
    for (const node of component)
      for (const [next] of neighbors[node]!) {
        checkBudget?.();
        if (!visited.has(next)) {
          visited.add(next);
          component.push(next);
        }
      }
    component.sort((a, b) => a - b);
    // Choose the first node farthest from any leaf, unless a root is supplied.
    const queue: number[] = [];
    for (const node of component)
      if (new Set(neighbors[node]!.map(([next]) => next)).size <= 1) {
        distance[node] = 0;
        queue.push(node);
      }
    for (const node of queue)
      for (const [next] of neighbors[node]!) {
        checkBudget?.();
        if (distance[next] === Infinity) {
          distance[next] = distance[node]! + 1;
          queue.push(next);
        }
      }
    const selected = index.get(attributes.root ?? "");
    let root = selected !== undefined && component.includes(selected) ? selected :
      component.find(i => ["true", "yes", "1"].includes(nodes[i]!.attributes.root?.toLowerCase() ?? ""));
    if (root === undefined) {
      root = component[0]!;
      if (component.length > 2)
        for (const node of component)
          if (distance[node]! > distance[root]!) root = node;
    }
    const tree = [root];
    depth[root] = 0;
    for (const node of tree)
      for (const [next, active] of neighbors[node]!) {
        checkBudget?.();
        if (active && depth[next] === -1) {
          depth[next] = depth[node]! + 1;
          children[node]!.push(next);
          tree.push(next);
        }
      }
    if (tree.length !== component.length)
      throw new UsageError("twopi: weight=0 disconnects the layout tree");
    for (let i = tree.length - 1; i >= 0; i--) {
      checkBudget?.();
      const node = tree[i]!;
      if (children[node]!.length)
        leaves[node] = children[node]!.reduce((sum, child) => sum + leaves[child]!, 0);
    }
    span[root] = 2 * Math.PI;
    for (const node of tree) {
      checkBudget?.();
      let lower = node === root ? 0 : angle[node]! - span[node]! / 2;
      for (const child of children[node]!) {
        span[child] = span[node]! * leaves[child]! / leaves[node]!;
        angle[child] = lower + span[child]! / 2;
        lower += span[child]!;
      }
      positions[node] = {
        x: radii[depth[node]!]! * Math.cos(angle[node]!) * sx,
        y: -radii[depth[node]!]! * Math.sin(angle[node]!) * sy
      };
      if (!Number.isFinite(positions[node]!.x) || !Number.isFinite(positions[node]!.y))
        throw new UsageError("non-finite twopi layout");
    }
    // Explicit overlap removal expands each component without changing ring angles.
    if (["false", "0"].includes(attributes.overlap ?? "true")) {
      let expansion = 1;
      for (let i = 0; i < component.length; i++)
        for (let j = 0; j < i; j++) {
          checkBudget?.();
          const a = component[i]!, b = component[j]!;
          const dx = Math.abs(positions[a]!.x - positions[b]!.x);
          const dy = Math.abs(positions[a]!.y - positions[b]!.y);
          expansion = Math.max(expansion, Math.min(
            dx ? ((nodes[a]!.width + nodes[b]!.width) / 2 + 8) / dx : Infinity,
            dy ? ((nodes[a]!.height + nodes[b]!.height) / 2 + 8) / dy : Infinity
          ));
        }
      for (const node of component) {
        positions[node]!.x *= expansion;
        positions[node]!.y *= expansion;
      }
    }
    // Pack disconnected components without changing their radial geometry.
    let left = Infinity, top = Infinity, width = -Infinity;
    for (const node of component) {
      checkBudget?.();
      left = Math.min(left, positions[node]!.x - nodes[node]!.width / 2);
      top = Math.min(top, positions[node]!.y - nodes[node]!.height / 2);
      width = Math.max(width, positions[node]!.x + nodes[node]!.width / 2);
    }
    for (const node of component) {
      positions[node]!.x += right - left;
      positions[node]!.y -= top;
    }
    right += width - left + 8;
  }
  return positions;
}

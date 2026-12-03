import type { MermaidBudget } from "../contracts.js";

// Tight-tree ranking followed by negative-cut exchanges, as in Dagre's
// network-simplex ranker. Work on the acyclic edges before subgraph constraints.
export function* compactRanksSteps(
  ranks: Map<string, number>,
  edges: readonly { from: string; to: string }[],
  budget: MermaidBudget
): Generator<void, void, void> {
  const tree = new Set<number>();
  const components: Set<string>[] = [];
  const connected = new Set<string>();
  for (const seed of ranks.keys()) {
    if (connected.has(seed)) continue;
    const component = new Set([seed]);
    while (true) {
      yield;
      budget.chargeWork(edges.length + component.size);
      let boundary = -1, least = Infinity;
      for (const [i, edge] of edges.entries()) {
        if (component.has(edge.from) === component.has(edge.to)) continue;
        const slack = ranks.get(edge.to)! - ranks.get(edge.from)! - 1;
        if (slack < least) { least = slack; boundary = i; }
      }
      if (boundary < 0) break;
      const edge = edges[boundary]!;
      const shift = component.has(edge.from) ? least : -least;
      for (const id of component) ranks.set(id, ranks.get(id)! + shift);
      component.add(edge.from); component.add(edge.to);
      tree.add(boundary);
    }
    for (const id of component) connected.add(id);
    components.push(component);
  }

  // Bound degenerate exchanges as well as charging all scans to the work budget.
  for (let iteration = 0; iteration < ranks.size * edges.length * 4; iteration++) {
    let changed = false;
    for (const leaving of [...tree].sort((a, b) => a - b)) {
      yield;
      budget.chargeWork(ranks.size + tree.size + edges.length * 2);
      const adjacency = new Map<string, string[]>();
      for (const i of tree) {
        if (i === leaving) continue;
        const e = edges[i]!;
        if (!adjacency.has(e.from)) adjacency.set(e.from, []);
        if (!adjacency.has(e.to)) adjacency.set(e.to, []);
        adjacency.get(e.from)!.push(e.to); adjacency.get(e.to)!.push(e.from);
      }
      const side = new Set([edges[leaving]!.to]);
      for (const id of side) for (const neighbor of adjacency.get(id) ?? []) side.add(neighbor);
      let cut = 0, entering = -1, delta = Infinity;
      for (const [i, e] of edges.entries()) {
        if (side.has(e.from) === side.has(e.to)) continue;
        cut += side.has(e.to) ? 1 : -1;
        if (side.has(e.from)) {
          const slack = ranks.get(e.to)! - ranks.get(e.from)! - 1;
          if (slack < delta) { delta = slack; entering = i; }
        }
      }
      if (cut >= 0 || entering < 0) continue;
      for (const id of side) ranks.set(id, ranks.get(id)! + delta);
      tree.delete(leaving); tree.add(entering);
      changed = true;
      break;
    }
    if (!changed) break;
  }
  for (const component of components) {
    const min = Math.min(...[...component].map(id => ranks.get(id)!));
    for (const id of component) ranks.set(id, ranks.get(id)! - min);
  }
}

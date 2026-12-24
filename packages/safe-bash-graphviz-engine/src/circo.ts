import type { GraphLayout, Point } from "@poe-code/graphviz-ast";

/** Circular blocks joined at articulation nodes; all distances are in points. */
export function circoPositions(graph: GraphLayout, checkBudget?: () => void): Point[] {
  const { nodes, edges, attributes } = graph;
  const separation = Number(attributes.mindist ?? 1) * 72;
  if (!Number.isFinite(separation) || separation < 0)
    throw new RangeError("invalid circo mindist");
  const indices = new Map(nodes.map((node, i) => [node.id, i]));
  const neighbors = nodes.map(() => new Set<number>());
  for (const edge of edges) {
    checkBudget?.();
    const a = indices.get(edge.tail.id)!, b = indices.get(edge.head.id)!;
    if (a !== b) {
      neighbors[a]!.add(b);
      neighbors[b]!.add(a);
    }
  }
  const adjacency = neighbors.map(list => [...list]);
  const discovered = nodes.map(() => -1), low = nodes.map(() => -1);
  const positions = nodes.map(() => ({ x: 0, y: 0 }));
  let clock = 0, offset = 0;
  for (let first = 0; first < nodes.length; first++) {
    checkBudget?.();
    if (discovered[first] !== -1) continue;
    const component: number[] = [first], blocks: number[][] = [];
    const pending: [number, number][] = [];
    const stack = [{ node: first, parent: -1, next: 0 }];
    discovered[first] = low[first] = clock++;
    // Iterative Tarjan traversal also handles long chains without call-stack growth.
    while (stack.length) {
      checkBudget?.();
      const frame = stack.at(-1)!;
      const a = frame.node;
      const b = adjacency[a]![frame.next++];
      if (b !== undefined) {
        if (b === frame.parent) continue;
        if (discovered[b] === -1) {
          pending.push([a, b]);
          component.push(b);
          discovered[b] = low[b] = clock++;
          stack.push({ node: b, parent: a, next: 0 });
        } else if (discovered[b]! < discovered[a]!) {
          pending.push([a, b]);
          low[a] = Math.min(low[a]!, discovered[b]!);
        }
      } else {
        stack.pop();
        if (frame.parent < 0) continue;
        const parent = frame.parent;
        low[parent] = Math.min(low[parent]!, low[a]!);
        if (low[a]! >= discovered[parent]!) {
          const block = new Set<number>();
          let edge: [number, number];
          do {
            checkBudget?.();
            edge = pending.pop()!;
            block.add(edge[0]);
            block.add(edge[1]);
          } while (edge[0] !== parent || edge[1] !== a);
          blocks.push([...block].sort((a, b) => discovered[a]! - discovered[b]!));
        }
      }
    }
    if (["true", "yes", "1"].includes(attributes.oneblock?.toLowerCase() ?? ""))
      blocks.splice(0, blocks.length, component);
    const membership = new Map(component.map(node => [node, [] as number[]]));
    blocks.forEach((block, i) => {
      for (const node of block) membership.get(node)!.push(i);
    });
    const root = component.find(i => nodes[i]!.id === attributes.root)
      ?? component.find(i => ["true", "yes", "1"].includes(nodes[i]!.attributes.root?.toLowerCase() ?? ""))
      ?? component.reduce((a, b) => adjacency[b]!.length > adjacency[a]!.length ? b : a);
    const visited = new Set<number>();
    const jobs = [{ node: root, direction: 0, parent: -1 }];
    for (let job = 0; job < jobs.length; job++) {
      checkBudget?.();
      const { node: anchor, direction, parent } = jobs[job]!;
      const children = membership.get(anchor)!.filter(i => !visited.has(i));
      for (let child = 0; child < children.length; child++) {
        checkBudget?.();
        const id = children[child]!;
        visited.add(id);
        const block = blocks[id]!;
        const start = block.indexOf(anchor);
        const order = [...block.slice(start), ...block.slice(0, start)];
        const angle = direction + (parent < 0
          ? 2 * Math.PI * child / children.length
          : Math.PI * ((child + 1) / (children.length + 1) - 0.5));
        const size = Math.max(...order.map(i => Math.max(nodes[i]!.width, nodes[i]!.height)));
        const radius = order.length === 2
          ? (size + separation) / 2
          : order.length * (size + separation) / (2 * Math.PI);
        const center = {
          x: positions[anchor]!.x + radius * Math.cos(angle),
          y: positions[anchor]!.y + radius * Math.sin(angle)
        };
        for (let k = 1; k < order.length; k++) {
          checkBudget?.();
          const node = order[k]!;
          const theta = angle + Math.PI + 2 * Math.PI * k / order.length;
          positions[node] = {
            x: center.x + radius * Math.cos(theta),
            y: center.y + radius * Math.sin(theta)
          };
          jobs.push({ node, direction: theta, parent: id });
        }
      }
    }
    // Pack connected components separately so unrelated nodes never share a circle.
    const left = Math.min(...component.map(i => positions[i]!.x - nodes[i]!.width / 2));
    const right = Math.max(...component.map(i => positions[i]!.x + nodes[i]!.width / 2));
    for (const i of component) {
      checkBudget?.();
      positions[i]!.x += offset - left;
      if (!Number.isFinite(positions[i]!.x) || !Number.isFinite(positions[i]!.y))
        throw new RangeError("circo coordinate limit exceeded");
    }
    offset += right - left + Math.max(8, separation);
  }
  return positions;
}

import { MermaidError, type MermaidBudget, type Point, type SceneNode } from '../contracts.js';

// Choose the shortest clear orthogonal corridor without crossing either endpoint.
// Explicit port stubs stay fixed; all candidate interiors include endpoint obstacles.
export function* architectureRoute(source: Point, target: Point, nodes: readonly SceneNode[], budget: MermaidBudget, routes: readonly { built: { points: readonly Point[] } }[]): Generator<void, Point[], void> {
  const xs = [(source.x + target.x) / 2];
  const ys = [(source.y + target.y) / 2];
  for (const node of nodes) {
    yield;
    budget.chargeWork();
    xs.push(node.x - 24, node.x + node.width + 24);
    ys.push(node.y - 24, node.y + node.height + 24);
  }
  let best: Point[] | undefined, distance = Infinity;
  for (let i = 0; i < xs.length + ys.length + 2; i++) {
    yield;
    const points = i === 0 ? [source, {x:target.x,y:source.y}, target]
      : i === 1 ? [source, {x:source.x,y:target.y}, target]
      : i < xs.length + 2 ? [source, {x:xs[i-2]!,y:source.y}, {x:xs[i-2]!,y:target.y}, target]
      : [source, {x:source.x,y:ys[i-xs.length-2]!}, {x:target.x,y:ys[i-xs.length-2]!}, target];
    let length = 0, blocked = false;
    for (let k = 1; k < points.length; k++) {
      const a = points[k-1]!, b = points[k]!;
      length += Math.abs(a.x-b.x) + Math.abs(a.y-b.y);
      for (const node of nodes) {
        budget.chargeWork();
        if ((a.x === b.x ? a.x > node.x-4 && a.x < node.x+node.width+4 && Math.max(a.y,b.y) > node.y-4 && Math.min(a.y,b.y) < node.y+node.height+4
          : a.y > node.y-4 && a.y < node.y+node.height+4 && Math.max(a.x,b.x) > node.x-4 && Math.min(a.x,b.x) < node.x+node.width+4)) {
          blocked = true;
          break;
        }
      }
      if (blocked) break;
    }
    // Break ties in favour of corridors that don't merge independent services' links.
    if (!blocked && length < distance) for (const { built } of routes) {
      for (let k = 1; k < points.length; k++) {
        const a = points[k-1]!, b = points[k]!;
        for (let j = 1; j < built.points.length; j++) {
          budget.chargeWork();
          const c = built.points[j-1]!, d = built.points[j]!;
          const horizontal = a.y === b.y && a.y === c.y && a.y === d.y;
          if (!horizontal && !(a.x === b.x && a.x === c.x && a.x === d.x)) continue;
          const axis = horizontal ? 'x' : 'y';
          length += Math.max(0, Math.min(Math.max(a[axis], b[axis]), Math.max(c[axis], d[axis]))
            - Math.max(Math.min(a[axis], b[axis]), Math.min(c[axis], d[axis])));
        }
      }
    }
    if (!blocked && length < distance) { best = points; distance = length; }
  }
  if (!best) throw new MermaidError('E_LIMIT', 'No clear architecture connection corridor within the layout');
  return best;
}

import { labelSize, type GraphLayout, type LayoutEdge, type Point } from "@poe-code/graphviz-ast";

interface Box extends Point {
  width: number;
  height: number;
}

function crosses(a: Point, b: Point, box: Box) {
  const dx = b.x - a.x,
    dy = b.y - a.y;
  const w = box.width / 2 + 3,
    h = box.height / 2 + 3;
  const x = box.x - (a.x + b.x) / 2,
    y = box.y - (a.y + b.y) / 2;
  // Separating axes of a segment and an axis-aligned rectangle.
  return (
    Math.abs(x) < w + Math.abs(dx) / 2 &&
    Math.abs(y) < h + Math.abs(dy) / 2 &&
    Math.abs(x * dy - y * dx) < w * Math.abs(dy) + h * Math.abs(dx)
  );
}

function detour(start: Point, end: Point, boxes: Box[], checkBudget?: () => void) {
  const points = [start, end];
  for (const box of boxes) {
    for (const x of [box.x - box.width / 2 - 3.5, box.x + box.width / 2 + 3.5])
      for (const y of [box.y - box.height / 2 - 3.5, box.y + box.height / 2 + 3.5]) points.push({ x, y });
  }
  // Find the shortest visible chain of corners, visiting the most promising first.
  const distance = points.map(() => Infinity);
  const score = points.map(() => Infinity);
  const previous: number[] = [];
  distance[0] = score[0] = 0;
  for (;;) {
    checkBudget?.();
    const i = score.indexOf(Math.min(...score));
    if (score[i] === Infinity) return;
    if (i === 1) {
      const path = [end];
      for (let j = 1; j; ) {
        j = previous[j]!;
        path.push(points[j]!);
      }
      return path.reverse();
    }
    score[i] = Infinity;
    const a = points[i]!;
    for (const [j, b] of points.entries()) {
      const d = distance[i]! + Math.hypot(b.x - a.x, b.y - a.y);
      if (d >= distance[j]! || boxes.some((box) => crosses(a, b, box))) continue;
      previous[j] = i;
      distance[j] = d;
      score[j] = d + Math.hypot(end.x - b.x, end.y - b.y);
    }
  }
}

function anchorLabel(edge: LayoutEdge, boxes: Box[], graph: GraphLayout) {
  const { width, height } = labelSize(edge.attributes);
  const a = edge.points[0]!,
    b = edge.points.at(-1)!;
  const segments = edge.points.slice(1).map((end, i) => {
    const start = edge.points[i]!;
    return {
      x: (start.x + end.x) / 2,
      y: (start.y + end.y) / 2,
      dx: end.x - start.x,
      dy: end.y - start.y,
      length: Math.hypot(end.x - start.x, end.y - start.y)
    };
  });
  if (edge.attributes.lhead || edge.attributes.ltail)
    segments.unshift({
      x: (a.x + b.x) / 2,
      y: (a.y + b.y) / 2,
      dx: b.x - a.x,
      dy: b.y - a.y,
      length: Infinity
    });
  for (const p of segments.sort((a, b) => b.length - a.length)) {
    for (const sign of [-1, 1]) {
      const len = Math.hypot(p.dx, p.dy);
      if (!len) continue;
      const nx = -p.dy / len,
        ny = p.dx / len;
      const offset = (Math.abs(nx) * width) / 2 + (Math.abs(ny) * height) / 2 + 5;
      const x = p.x - sign * nx * offset,
        y = p.y - sign * ny * offset;
      if (x < width / 2 || x + width / 2 > graph.width || y < height / 2 || y + height / 2 > graph.height)
        continue;
      if (
        boxes.some(
          (box) =>
            Math.abs(box.x - x) < (width + box.width) / 2 + 2 &&
            Math.abs(box.y - y) < (height + box.height) / 2 + 2
        )
      )
        continue;
      if (
        graph.edges.some((other) =>
          other.points.slice(1).some((end, i) => crosses(other.points[i]!, end, { x, y, width, height }))
        )
      )
        continue;
      edge.label = { x, y };
      return;
    }
  }
}

export function routeObstacles(graph: GraphLayout, layout: string, checkBudget?: () => void) {
  const titles = graph.clusters.flatMap((c) => {
    if (!c.attributes.label) return [];
    const size = labelSize(c.attributes);
    // Cross the packed frame clear of its title, including the top inset.
    if (layout === "osage")
      return [{ width: size.width, height: size.height + 6, x: c.x + c.width / 2, y: c.y + size.height / 2 + 3 }];
    return [{ ...size, x: c.x + c.width / 2, y: c.y + size.height / 2 + 6 }];
  });
  if (layout === "dot" && !titles.length) return;
  const boxes = [...titles, ...graph.nodes];
  // Bound the visibility search on dense or untrusted input.
  if (graph.edges.length > 512 || boxes.length > 64 || boxes.length ** 3 * graph.edges.length > 4000000)
    return;
  for (const edge of graph.edges) {
    checkBudget?.();
    if (
      !edge.path ||
      edge.tail.id === edge.head.id ||
      edge.tail.port ||
      edge.head.port ||
      edge.tail.compass ||
      edge.head.compass ||
      edge.endpointLabels?.length ||
      edge.xlabel
    )
      continue;
    if (edge.attributes.lhead || edge.attributes.ltail) {
      if (edge.attributes.label && ["true", "1"].includes(graph.attributes.compound ?? ""))
        anchorLabel(edge, boxes, graph);
      continue;
    }
    const obstacles = [
      ...titles,
      ...graph.nodes.filter((n) => n.id !== edge.tail.id && n.id !== edge.head.id)
    ];
    const blockers = layout === "dot" ? titles : obstacles;
    if (!edge.points.slice(1).some((end, i) => blockers.some((box) => crosses(edge.points[i]!, end, box))))
      continue;
    const extra = layout === "neato" ? 10 : layout === "osage" ? 5 : 0;
    const padded = obstacles.map((box) =>
      layout === "osage" && !("id" in box)
        ? box
        : { x: box.x, y: box.y, width: box.width + extra * 2, height: box.height + extra * 2 }
    );
    const route =
      detour(edge.points[0]!, edge.points.at(-1)!, padded, checkBudget) ??
      (extra ? detour(edge.points[0]!, edge.points.at(-1)!, obstacles, checkBudget) : undefined);
    if (!route) continue;
    // Reattach to the outline along the new heading so arrowheads stay outside.
    if (route.length > 2) {
      for (const [id, i, j] of [
        [edge.tail.id, 0, 1],
        [edge.head.id, route.length - 1, route.length - 2]
      ] as const) {
        const node = graph.nodes.find((n) => n.id === id)!;
        if (!["ellipse", "oval", "circle", "doublecircle"].includes(node.attributes.shape ?? "ellipse"))
          continue;
        if ((i === 0 ? edge.attributes.tailclip : edge.attributes.headclip) === "false") continue;
        const dx = route[j]!.x - node.x,
          dy = route[j]!.y - node.y;
        const scale = Math.hypot((dx * 2) / node.width, (dy * 2) / node.height);
        if (scale <= 1) continue;
        const point = { x: node.x + dx / scale, y: node.y + dy / scale };
        if (!obstacles.some((box) => crosses(point, route[j]!, box))) route[i] = point;
      }
    }
    edge.points = route;
    edge.path = route.map((p, i) => `${i ? "L" : "M"}${+p.x.toFixed(3)},${+p.y.toFixed(3)}`).join("");
    if (edge.attributes.label) anchorLabel(edge, boxes, graph);
  }
}

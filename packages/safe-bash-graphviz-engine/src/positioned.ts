import { labelSize, layoutGraph, type DotGraph, type GraphLayout, type LayoutOptions, type Point } from "@poe-code/graphviz-ast";
import { UsageError } from "./common.js";

/** -n2 keeps supplied cubic splines; missing splines use the normal router. */
export function positionedGraph(
  ast: DotGraph,
  graph: GraphLayout,
  positions: Point[],
  invertY: boolean,
  options: LayoutOptions
): GraphLayout {
  const point = (text: string) => {
    options.checkBudget?.();
    const parts = text.split(",");
    const x = Number(parts[0]),
      y = -Number(parts[1]);
    if (
      parts.length !== 2 ||
      parts.some((part) => !part.trim()) ||
      !Number.isFinite(x) ||
      !Number.isFinite(y)
    )
      throw new UsageError("invalid neato edge position");
    return { x, y };
  };
  const retained = graph.edges.map((edge) => {
    options.checkBudget?.();
    if (edge.attributes.pos === undefined) return undefined;
    const splines = edge.attributes.pos.split(";").map((text) => {
      const tokens = text.split("\n").join(" ").split("\t").join(" ").split(" ").filter(Boolean);
      const markers: { kind: string; point: Point }[] = [];
      while (tokens[0]?.startsWith("e,") || tokens[0]?.startsWith("s,")) {
        const token = tokens.shift()!;
        markers.push({ kind: token[0]!, point: point(token.slice(2)) });
      }
      const points = tokens.map(point);
      if (points.length < 4 || (points.length - 1) % 3)
        throw new UsageError("invalid neato edge spline");
      return { points, markers };
    });
    return {
      splines,
      label: edge.attributes.lp === undefined ? undefined : {
        ...point(edge.attributes.lp),
        ...labelSize(edge.attributes)
      }
    };
  });
  // Shift input nodes and retained curves together before the normal canvas calculation.
  // Include full label extents as well as curves before finding the common translation.
  const points = retained.flatMap((edge) =>
    edge
      ? [
          ...edge.splines.flatMap((spline) => [
            ...spline.points,
            ...spline.markers.map((marker) => marker.point)
          ]),
          ...(edge.label ? [
            { x: edge.label.x - edge.label.width / 2, y: edge.label.y - edge.label.height / 2 },
            { x: edge.label.x + edge.label.width / 2, y: edge.label.y + edge.label.height / 2 }
          ] : [])
        ]
      : []
  );
  let left = 0,
    top = 0;
  for (const p of [...positions, ...points]) {
    left = Math.min(left, p.x);
    top = Math.min(top, p.y);
  }
  const placed = layoutGraph(ast, {
    ...options,
    positions: positions.map((p) => ({ x: p.x - left, y: p.y - top }))
  });
  if (!positions.length) return placed;
  const dx = placed.nodes[0]!.x - positions[0]!.x,
    dy = placed.nodes[0]!.y - positions[0]!.y;
  const translate = (p: Point) => ({ x: p.x + dx, y: p.y + dy });
  for (const p of points) {
    placed.width = Math.max(placed.width, p.x + dx + 4);
    placed.height = Math.max(placed.height, p.y + dy + 4);
  }
  const rounded = (value: number) => Math.round(value * 1000) / 1000;
  const coordinate = (p: Point) =>
    `${rounded(p.x + dx)},${rounded(invertY ? p.y + dy : placed.height - p.y - dy)}`;
  for (const [index, retainedEdge] of retained.entries()) {
    options.checkBudget?.();
    if (!retainedEdge) continue;
    const edge = placed.edges[index]!;
    edge.splines = retainedEdge.splines.map((spline) => ({
      points: spline.points.map(translate),
      markers: spline.markers.map((marker) => ({ ...marker, point: translate(marker.point) }))
    }));
    edge.points = edge.splines.flatMap((spline) => spline.points);
    edge.path = edge.splines
      .map((spline) => {
        const [first, ...rest] = spline.points;
        return `M${first!.x},${first!.y}${rest.map((p, index) => `${index % 3 ? " " : "C"}${p.x},${p.y}`).join("")}`;
      })
      .join(" ");
    edge.attributes.pos = retainedEdge.splines
      .map((spline) =>
        [
          ...spline.markers.map((marker) => `${marker.kind},${coordinate(marker.point)}`),
          ...spline.points.map(coordinate)
        ].join(" ")
      )
      .join(";");
    if (retainedEdge.label) edge.label = translate(retainedEdge.label);
  }
  return placed;
}

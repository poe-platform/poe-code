import {
  assignAttributes,
  isHtmlId,
  renderSvg,
  serializeDot,
  type Attributes,
  type DotGraph,
  type GraphLayout,
  type NodeRef,
  type Statement
} from "@poe-code/graphviz-ast";
import { parseXml, type XmlElement } from "@poe-code/xml-ast";
import { xdotAttributes } from "./xdot-input.js";

type Point = [number, number];
export type Operation = {
  op: string;
  [key: string]: string | number | number[] | Point[] | { frac: number; color: string }[];
};
const rounded = (value: number) => Math.round(value * 1000) / 1000;
const format = (value: number) => String(rounded(value));
const attribute = (element: XmlElement, name: string) =>
  element.attributes.find((value) => value.name === name)?.value ?? "";

/** The SVG renderer emits only absolute M/L/C/Z paths. Keep its exact curves. */
export function pathOperations(
  path: string,
  height: number,
  filled = false,
  invertY = false,
  origin = { x: 0, y: 0 }
): Operation[] {
  const tokens: (string | number)[] = [];
  let offset = 0;
  while (offset < path.length) {
    const character = path[offset]!;
    if ("MLCZ".includes(character)) {
      tokens.push(character);
      offset++;
    } else if (" ,\t\n\r".includes(character)) offset++;
    else {
      const start = offset++;
      while (offset < path.length && "0123456789.eE+-".includes(path[offset]!)) offset++;
      tokens.push(Number(path.slice(start, offset)));
    }
  }
  const operations: Operation[] = [];
  const curved = path.includes("C");
  let points: Point[] = [];
  const line = (point: Point) => {
    const previous = points.at(-1)!;
    if (curved)
      points.push(
        [rounded((2 * previous[0] + point[0]) / 3), rounded((2 * previous[1] + point[1]) / 3)],
        [rounded((previous[0] + 2 * point[0]) / 3), rounded((previous[1] + 2 * point[1]) / 3)]
      );
    points.push(point);
  };
  for (let index = 0; index < tokens.length; ) {
    const command = tokens[index++];
    if (command === "Z") {
      line(points[0]!);
      continue;
    }
    const next: Point[] = [];
    for (let count = command === "C" ? 3 : 1; count; count--) {
      const x = Number(tokens[index++]),
        y = Number(tokens[index++]);
      next.push([rounded(x - origin.x), rounded((invertY ? y : height - y) - origin.y)]);
    }
    if (command === "M") {
      points = next;
      operations.push({ op: curved ? (filled ? "B" : "b") : filled ? "P" : "L", points });
    } else if (command === "C") points.push(...next);
    else line(next[0]!);
  }
  return operations;
}

export function drawing(
  element: XmlElement,
  height: number,
  invertY: boolean,
  origin = { x: 0, y: 0 }
): Operation[] {
  const a = (name: string) => attribute(element, name);
  const n = (name: string) => Number(a(name));
  const pt = (x: number, y: number): Point => [
    rounded(x - origin.x),
    rounded((invertY ? y : height - y) - origin.y)
  ];
  const result: Operation[] = [];
  const fill = a("fill") || "black";
  const filled = fill !== "none";
  if (element.name === "text")
    return [
      { op: "F", size: n("font-size"), face: a("font-family") },
      { op: "c", grad: "none", color: fill },
      {
        op: "t",
        fontchar:
          (a("font-weight") === "bold" ? 1 : 0) |
          (a("font-style") === "italic" ? 2 : 0) |
          (a("text-decoration").includes("underline") ? 4 : 0) |
          (a("text-decoration").includes("line-through") ? 32 : 0)
      },
      { op: "T", pt: pt(n("x"), n("y")), align: "c", width: n("textLength"), text: element.text }
    ];
  if (!["ellipse", "rect", "polygon", "path"].includes(element.name)) return result;
  result.push({ op: "c", grad: "none", color: a("stroke") || "transparent" });
  if (filled) result.push({ op: "C", grad: "none", color: fill });
  if (a("stroke-width")) result.push({ op: "S", style: `setlinewidth(${a("stroke-width")})` });
  if (a("stroke-dasharray"))
    result.push({ op: "S", style: a("stroke-dasharray") === "1,3" ? "dotted" : "dashed" });
  if (element.name === "ellipse")
    result.push({ op: filled ? "E" : "e", rect: [...pt(n("cx"), n("cy")), n("rx"), n("ry")] });
  else if (element.name === "polygon")
    result.push({
      op: filled ? "P" : "p",
      points: a("points")
        .split(" ")
        .filter(Boolean)
        .map((pair) => {
          const [x, y] = pair.split(",").map(Number);
          return pt(x!, y!);
        })
    });
  else if (element.name === "rect") {
    const x = n("x"),
      y = n("y"),
      w = n("width"),
      h = n("height"),
      r = Math.min(n("rx"), w / 2, h / 2);
    if (!r)
      result.push({
        op: filled ? "P" : "p",
        points: [pt(x, y), pt(x + w, y), pt(x + w, y + h), pt(x, y + h)]
      });
    else {
      // Cubic approximation of the renderer's rounded rectangle, including its straight sides.
      const k = r * (1 - 0.5522847498);
      result.push({
        op: filled ? "B" : "b",
        points: [
          pt(x + r, y),
          pt(x + r, y),
          pt(x + w - r, y),
          pt(x + w - r, y),
          pt(x + w - k, y),
          pt(x + w, y + k),
          pt(x + w, y + r),
          pt(x + w, y + r),
          pt(x + w, y + h - r),
          pt(x + w, y + h - r),
          pt(x + w, y + h - k),
          pt(x + w - k, y + h),
          pt(x + w - r, y + h),
          pt(x + w - r, y + h),
          pt(x + r, y + h),
          pt(x + r, y + h),
          pt(x + k, y + h),
          pt(x, y + h - k),
          pt(x, y + h - r),
          pt(x, y + h - r),
          pt(x, y + r),
          pt(x, y + r),
          pt(x, y + k),
          pt(x + k, y),
          pt(x + r, y)
        ]
      });
    }
  } else result.push(...pathOperations(a("d"), height, filled, invertY, origin));
  return result;
}

// Hyperlinks and arrow groups carry presentation; their children retain absolute coordinates.
function ungroup(elements: XmlElement[]): XmlElement[] {
  return elements.flatMap((element) =>
    element.name === "a" ||
    (element.name === "g" && !["node", "edge", "cluster"].includes(attribute(element, "class")))
      ? ungroup(element.children)
      : [element]
  );
}

function labelGeometry(
  elements: XmlElement[],
  height: number,
  invertY: boolean,
  origin: { x: number; y: number }
): Attributes {
  const text = ungroup(elements).filter((element) => element.name === "text");
  if (!text.length) return {};
  let left = Infinity,
    right = -Infinity,
    top = Infinity,
    bottom = -Infinity;
  for (const element of text) {
    const x = Number(attribute(element, "x")),
      size = Number(attribute(element, "font-size"));
    const y = Number(attribute(element, "y")) - size * 0.35;
    const width = Number(attribute(element, "textLength"));
    left = Math.min(left, x - width / 2);
    right = Math.max(right, x + width / 2);
    top = Math.min(top, y - size * 0.6);
    bottom = Math.max(bottom, y + size * 0.6);
  }
  return {
    lp: `${format((left + right) / 2 - origin.x)},${format((invertY ? (top + bottom) / 2 : height - (top + bottom) / 2) - origin.y)}`,
    lwidth: format((right - left) / 72),
    lheight: format((bottom - top) / 72)
  };
}

interface Scope {
  name: string;
  jsonName: string;
  attributes: Attributes;
  nodes: Set<string>;
  edges: Set<number>;
  children: Scope[];
  named: Map<string, Scope>;
}

/** Retain subgraph membership while expanding edge chains/products once, as the layout does. */
function scopes(
  ast: DotGraph,
  graph: GraphLayout,
  inputOnly = false
): { root: Scope; subgraphs: Scope[]; owners: Map<number, Scope>; nodeNames: Map<string, string> } {
  const subgraphs: Scope[] = [],
    owners = new Map<number, Scope>(),
    strict = new Map<string, number>();
  let edgeIndex = 0;
  const nodeNames = new Map<string, string>();
  const node = (ref: NodeRef, scope: Scope) => {
    scope.nodes.add(ref.id);
    if (!nodeNames.has(ref.id))
      nodeNames.set(ref.id, isHtmlId(ref, "id", ref.id) ? ref.id.slice(1, -1) : ref.id);
  };
  const root: Scope = {
    name: ast.id ?? "%3",
    jsonName: isHtmlId(ast, "id", ast.id) ? ast.id!.slice(1, -1) : ast.id ?? "%3",
    attributes: graph.attributes,
    nodes: new Set(),
    edges: new Set(),
    children: [],
    named: new Map()
  };
  const walk = (statements: Statement[], scope: Scope) => {
    for (const statement of statements) {
      if (statement.kind === "attributes") {
        if (statement.target === "graph") assignAttributes(scope.attributes, statement.attributes);
      } else if (statement.kind === "node") node(statement.node, scope);
      else {
        const ends = (statement.kind === "subgraph" ? [statement] : statement.endpoints)
          .map((endpoint) => {
            if (Array.isArray(endpoint)) {
              for (const ref of endpoint) node(ref, scope);
              return endpoint.map((node) => node.id);
            }
            if (!("kind" in endpoint)) {
              node(endpoint, scope);
              return [endpoint.id];
            }
            let child = endpoint.id === undefined ? undefined : scope.named.get(endpoint.id);
            if (!child) {
              child = {
                name: endpoint.id ?? `%${subgraphs.length + 5}`,
                jsonName: isHtmlId(endpoint, "id", endpoint.id)
                  ? endpoint.id!.slice(1, -1) : endpoint.id ?? `%${subgraphs.length + 5}`,
                attributes: { ...scope.attributes },
                nodes: new Set(),
                edges: new Set(),
                children: [],
                named: new Map()
              };
              if (endpoint.id !== undefined) scope.named.set(endpoint.id, child);
              scope.children.push(child);
              subgraphs.push(child);
            }
            walk(endpoint.statements, child);
            for (const id of child.nodes) scope.nodes.add(id);
            for (const id of child.edges) scope.edges.add(id);
            return child.nodes;
          })
          .map((ids) => [...ids]);
        if (statement.kind === "subgraph") continue;
        for (let i = 1; i < ends.length; i++)
          for (const tail of ends[i - 1]!)
            for (const head of ends[i]!) {
              const key = JSON.stringify(
                ast.directed || tail <= head ? [tail, head] : [head, tail]
              );
              const existing = ast.strict ? strict.get(key) : undefined;
              const index = existing ?? edgeIndex++;
              strict.set(key, index);
              scope.edges.add(index);
              if (existing === undefined) owners.set(index, scope);
            }
      }
    }
  };
  // Do not mutate the layout's attribute object while resolving lexical scopes.
  root.attributes = inputOnly ? {} : { ...graph.attributes };
  walk(ast.statements, root);
  // Clusters induce their contained edges regardless of declaration scope/order.
  // Scope × edge traversal is bounded by renderGraph's quadratic admission cost.
  for (let index = subgraphs.length - 1; index >= 0; index--) {
    const scope = subgraphs[index]!;
    if (scope.name.startsWith("cluster")) {
      scope.edges.clear();
      for (const [edgeIndex, edge] of graph.edges.entries())
        if (scope.nodes.has(edge.tail.id) && scope.nodes.has(edge.head.id)) scope.edges.add(edgeIndex);
    }
    // Ordinary ancestors inherit cluster edges, but ordinary children do not.
    for (const child of scope.children)
      for (const edgeIndex of child.edges) scope.edges.add(edgeIndex);
  }
  return { root, subgraphs, owners, nodeNames };
}

// Remove only the DOT lexical wrapper; quoted strings and inner markup are data.
function jsonAttributes(attributes: Attributes): Attributes {
  return Object.fromEntries(Object.entries(attributes).map(([key, value]) =>
    [key, isHtmlId(attributes, key, value) ? value.slice(1, -1) : value]
  ));
}

// https://graphviz.org/docs/outputs/xdot/ uses byte counts, not JavaScript string lengths.
function xdotOperation(operation: Operation, legacy: boolean): string {
  const string = (value: string) => `${new TextEncoder().encode(value).length} -${value}`;
  switch (operation.op) {
    case "c":
    case "C":
      return `${operation.op} ${string(legacy ? (operation.color as string).split(":")[0]!.split(";")[0]! : (operation.color as string))}`;
    case "S":
      return `S ${string(operation.style as string)}`;
    case "F":
      return `F ${operation.size} ${string(operation.face as string)}`;
    case "t":
      return `t ${operation.fontchar}`;
    case "T":
      return `T ${(operation.pt as number[]).join(" ")} ${operation.align === "l" ? -1 : operation.align === "r" ? 1 : 0} ${operation.width} ${string(operation.text as string)}`;
    case "e":
    case "E":
      return `${operation.op} ${(operation.rect as number[]).join(" ")}`;
    default: {
      const points = operation.points as Point[];
      // Bézier fill letters are reversed between xdot strings and Graphviz JSON.
      const op = operation.op === "b" ? "B" : operation.op === "B" ? "b" : operation.op;
      return `${op} ${points.length} ${points.flat().join(" ")}`;
    }
  }
}

export function structuredOutput(
  ast: DotGraph,
  graph: GraphLayout,
  formatName: "json" | "json0" | "dot_json" | "xdot_json" | "dot" | "xdot" | "xdot1.2" | "xdot1.4",
  invertY = false,
  retainEdgePositions = false,
  maxOutputBytes?: number,
  origin = { x: 0, y: 0 }
): string {
  if (formatName === "dot_json" || formatName === "xdot_json") {
    const { root, subgraphs, nodeNames } = scopes(ast, graph, true);
    const attributes = (value: Attributes) => formatName === "xdot_json"
      ? xdotAttributes(jsonAttributes(value)) : jsonAttributes(value);
    const indices = new Map(graph.nodes.map((node, index) => [node.id, index + subgraphs.length]));
    const objects = [
      ...subgraphs.map((scope, index) => ({
        ...attributes(scope.attributes),
        name: scope.jsonName,
        _gvid: index,
        ...(scope.children.length
          ? { subgraphs: scope.children.map((child) => subgraphs.indexOf(child)) }
          : {}),
        ...(scope.nodes.size ? { nodes: [...scope.nodes].map((id) => indices.get(id)!) } : {}),
        ...(scope.edges.size ? { edges: [...scope.edges] } : {})
      })),
      ...graph.nodes.map((node) => ({
        label: "\\N",
        ...attributes(node.attributes),
        name: nodeNames.get(node.id)!,
        _gvid: indices.get(node.id)!
      }))
    ];
    const edges = graph.edges.map((edge, index) => ({
      ...attributes(edge.attributes),
      _gvid: index,
      tail: indices.get(edge.tail.id)!,
      head: indices.get(edge.head.id)!,
      ...(edge.tail.port || edge.tail.compass
        ? { tailport: [edge.tail.port, edge.tail.compass].filter(Boolean).join(":") }
        : {}),
      ...(edge.head.port || edge.head.compass
        ? { headport: [edge.head.port, edge.head.compass].filter(Boolean).join(":") }
        : {})
    }));
    return (
      JSON.stringify({
        ...attributes(root.attributes),
        name: root.jsonName,
        directed: graph.directed,
        strict: graph.strict,
        _subgraph_cnt: subgraphs.length,
        ...(objects.length ? { objects } : {}),
        ...(edges.length ? { edges } : {})
      }) + "\n"
    );
  }
  const height = graph.height;
  const x = (value: number) => value - origin.x;
  const y = (value: number) => (invertY ? value : height - value) - origin.y;
  const point = (p: { x: number; y: number }) => `${format(x(p.x))},${format(y(p.y))}`;
  // XDOT 1.2 has no gradient paint operation; keep its first-color fallback.
  const drawingGraph = formatName === "xdot1.2" ? {
    ...graph,
    nodes: graph.nodes.map(node => node.attributes.fillcolor?.includes(":") ? {
      ...node,
      attributes: { ...node.attributes, fillcolor: node.attributes.fillcolor.split(":", 1)[0]!.split(";", 1)[0]! }
    } : node)
  } : graph;
  const svg = parseXml(renderSvg(drawingGraph));
  const elements = svg.children.find(
    (element) => attribute(element, "class") === "graph"
  )!.children;
  const groups = (kind: string) =>
    elements.filter((element) => attribute(element, "class") === kind);
  const nodeGroups = new Map(
    groups("node").map((element) => [
      element.children.find((child) => child.name === "title")!.text,
      element.children
    ])
  );
  const clusterGroups = new Map(
    groups("cluster").map((element) => [
      element.children.find((child) => child.name === "title")!.text,
      element.children
    ])
  );
  const edgeGroups = groups("edge");
  const fields = (children: XmlElement[]) => {
    if (formatName === "json0") return {};
    children = ungroup(children);
    const draw = children
      .filter((element) => element.name !== "text")
      .flatMap((element) => drawing(element, height, invertY, origin));
    const label = children
      .filter((element) => element.name === "text")
      .flatMap((element) => drawing(element, height, invertY, origin));
    return {
      ...(draw.length ? { _draw_: draw } : {}),
      ...(label.length ? { _ldraw_: label } : {})
    };
  };
  const { root, subgraphs, owners, nodeNames } = scopes(ast, graph);
  const indices = new Map(graph.nodes.map((node, index) => [node.id, index + subgraphs.length]));
  const clusters = new Map(graph.clusters.map((cluster) => [cluster.id, cluster]));
  const graphAttributes: Attributes = {
    ...graph.attributes,
    bb: `${format(x(0))},${format(y(height))},${format(x(graph.width))},${format(y(0))}`,
    ...labelGeometry(elements, height, invertY, origin)
  };
  const subgraphAttributes = subgraphs.map((scope) => {
    const cluster = clusters.get(scope.name);
    return {
      ...scope.attributes,
      ...(cluster
        ? {
            ...cluster.attributes,
            bb: `${format(x(cluster.x))},${format(y(cluster.y + cluster.height))},${format(x(cluster.x + cluster.width))},${format(y(cluster.y))}`,
            ...labelGeometry(clusterGroups.get(scope.name) ?? [], height, invertY, origin)
          }
        : {})
    };
  });
  const nodeAttributes = graph.nodes.map((node) => ({
    ...node.attributes,
    label: node.attributes.label ?? "\\N",
    pos: point(node),
    width: format(node.width / 72),
    height: format(node.height / 72)
  }));
  const edgeAttributes = graph.edges.map((edge) => {
    const parts = pathOperations(edge.path, height, false, invertY, origin);
    const curve = parts.flatMap((part) => {
      const points = part.points as Point[];
      if (part.op !== "L") return points;
      return points.flatMap((p, index) => {
        if (!index) return [p];
        const previous = points[index - 1]!;
        return [
          [(2 * previous[0] + p[0]) / 3, (2 * previous[1] + p[1]) / 3],
          [(previous[0] + 2 * p[0]) / 3, (previous[1] + 2 * p[1]) / 3],
          p
        ] as Point[];
      });
    });
    const a = edge.attributes;
    const head =
      ((graph.directed && a.dir !== "none" && a.dir !== "back") ||
        a.dir === "both" ||
        a.dir === "forward") &&
      a.arrowhead !== "none";
    const tail = (a.dir === "back" || a.dir === "both") && a.arrowtail !== "none";
    const pos = [
      ...(head && edge.points.length ? ["e," + point(edge.points.at(-1)!)] : []),
      ...(tail && edge.points.length ? ["s," + point(edge.points[0]!)] : []),
      ...curve.map((p) => p.map(format).join(","))
    ].join(" ");
    return {
      ...a,
      ...(edge.tail.port || edge.tail.compass
        ? { tailport: [edge.tail.port, edge.tail.compass].filter(Boolean).join(":") }
        : {}),
      ...(edge.head.port || edge.head.compass
        ? { headport: [edge.head.port, edge.head.compass].filter(Boolean).join(":") }
        : {}),
      ...(curve.length
        ? {
            pos:
              retainEdgePositions && a.pos !== undefined
                ? a.pos
                    .split(";")
                    .map((spline) =>
                      spline
                        .split(" ")
                        .map((token) => {
                          const parts = token.split(",");
                          const index = parts.length - 2;
                          parts[index] = format(Number(parts[index]) - origin.x);
                          parts[index + 1] = format(Number(parts[index + 1]) - origin.y);
                          return parts.join(",");
                        })
                        .join(" ")
                    )
                    .join(";")
                : pos
          }
        : {}),
      ...(a.label && edge.points.length ? { lp: point(edge.label) } : {})
    };
  });
  let visibleEdge = 0;
  const edges =
    formatName === "dot"
      ? []
      : graph.edges.map((edge, index) => {
          const children =
            formatName === "json0" || !edge.points.length || edge.attributes.style?.includes("invis")
              ? []
              : edgeGroups[visibleEdge++]!.children;
          const arrows = (kind: string) =>
            children
              .filter((element) => attribute(element, "class") === kind)
              .flatMap((element) => ungroup(element.children))
              .flatMap((element) => drawing(element, height, invertY, origin));
          const head = arrows("arrowhead"),
            tail = arrows("arrowtail");
          return {
            ...(formatName === "json" || formatName === "json0"
              ? jsonAttributes(edgeAttributes[index]!) : edgeAttributes[index]),
            ...fields(
              children.filter(
                (element) => !["arrowhead", "arrowtail"].includes(attribute(element, "class"))
              )
            ),
            ...(head.length ? { _hdraw_: head } : {}),
            ...(tail.length ? { _tdraw_: tail } : {}),
            _gvid: index,
            tail: indices.get(edge.tail.id)!,
            head: indices.get(edge.head.id)!
          };
        });
  const xdot = formatName === "xdot" || formatName === "xdot1.2" || formatName === "xdot1.4";
  if (formatName === "dot" || xdot) {
    const drawingAttributes = (value: {
      _draw_?: Operation[];
      _ldraw_?: Operation[];
      _hdraw_?: Operation[];
      _tdraw_?: Operation[];
    }): Attributes =>
      Object.fromEntries(
        (["_draw_", "_ldraw_", "_hdraw_", "_tdraw_"] as const).flatMap((key) =>
          value[key]
            ? [
                [
                  key,
                  value[key]
                    .filter((operation) => formatName === "xdot" || operation.op !== "t")
                    .map((operation) => xdotOperation(operation, formatName === "xdot1.2"))
                    .join(" ")
                ]
              ]
            : []
        )
      );
    if (xdot)
      Object.assign(graphAttributes, {
        xdotversion: formatName === "xdot" ? "1.7" : formatName.slice(4),
        ...drawingAttributes(fields(elements))
      });
    const body = (scope: Scope): Statement[] => [
      {
        kind: "attributes",
        target: "graph",
        attributes:
          scope === root
            ? graphAttributes
            : {
                ...subgraphAttributes[subgraphs.indexOf(scope)]!,
                ...(xdot ? drawingAttributes(fields(clusterGroups.get(scope.name) ?? [])) : {})
              }
      },
      ...[...scope.nodes].map((id) => ({
        kind: "node" as const,
        node: { id },
        attributes:
          scope === root
            ? {
                ...nodeAttributes[indices.get(id)! - subgraphs.length]!,
                ...(xdot ? drawingAttributes(fields(nodeGroups.get(id) ?? [])) : {})
              }
            : {}
      })),
      ...scope.children.map((child) => ({
        kind: "subgraph" as const,
        id: child.name,
        statements: body(child)
      })),
      ...[...scope.edges]
        .filter((index) => owners.get(index) === scope)
        .map((index) => ({
          kind: "edge" as const,
          endpoints: [graph.edges[index]!.tail, graph.edges[index]!.head],
          attributes: {
            ...edgeAttributes[index]!,
            ...(xdot ? drawingAttributes(edges[index]!) : {})
          }
        }))
    ];
    return serializeDot({ ...ast, statements: body(root) }, maxOutputBytes);
  }
  const objects = [
    ...subgraphs.map((scope, index) => ({
      ...jsonAttributes(subgraphAttributes[index]!),
      ...fields(clusterGroups.get(scope.name) ?? []),
      name: scope.jsonName,
      _gvid: index,
      ...(scope.children.length
        ? { subgraphs: scope.children.map((child) => subgraphs.indexOf(child)) }
        : {}),
      ...(scope.nodes.size ? { nodes: [...scope.nodes].map((id) => indices.get(id)!) } : {}),
      ...(scope.edges.size ? { edges: [...scope.edges] } : {})
    })),
    ...graph.nodes.map((node, index) => ({
      ...jsonAttributes(nodeAttributes[index]!),
      ...fields(nodeGroups.get(node.id) ?? []),
      name: nodeNames.get(node.id)!,
      _gvid: indices.get(node.id)!
    }))
  ];
  return (
    JSON.stringify({
      ...jsonAttributes(graphAttributes),
      ...fields(elements),
      name: root.jsonName,
      directed: graph.directed,
      strict: graph.strict,
      ...(formatName === "json" ? { xdotversion: "1.7" } : {}),
      _subgraph_cnt: subgraphs.length,
      ...(objects.length ? { objects } : {}),
      ...(edges.length ? { edges } : {})
    }) + "\n"
  );
}

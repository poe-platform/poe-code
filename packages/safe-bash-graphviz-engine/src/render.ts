import {
  parseDot,
  serializeDot,
  layoutGraph,
  graphOutputSize,
  labelSize,
  type DotGraph,
  type NodeRef,
  type Statement,
  type Subgraph,
  type LayoutOptions,
  type GraphLayout,
  type Point
} from "@poe-code/graphviz-ast";
import { UsageError, type GraphvizLimits, type GraphvizCommandsOptions } from "./common.js";
import { renderSvg } from "./svg.js";
import { positionedGraph } from "./positioned.js";
import { circoPositions } from "./circo.js";
import { sfdpPositions } from "./sfdp.js";
import { neatoPositions } from "./neato.js";
import { fdpPositions } from "./fdp.js";
import { osageGraph } from "./osage.js";
import { routeObstacles } from "./obstacle-routing.js";
import { twopiPositions } from "./twopi.js";
import { clusterPositions } from "./cluster-positions.js";
import { postscript, imageMap, pic } from "./vector-output.js";
import { tk } from "./tk.js";
import { structuredOutput } from "./structured-output.js";
import { fig } from "./fig.js";
import { pov } from "./pov.js";
function admit(
  graph: DotGraph,
  limits: GraphvizLimits,
  circo: boolean,
  iterations: { layout: string; value: string } | undefined,
  reserve?: (bytes: number) => void,
  checkBudget?: () => void,
  sfdpIterations?: string,
  radial = false
): number {
  reserve?.(1024);
  const nodes = new Set<string>();
  let edges = 0,
    minlen = 1,
    count = 0,
    labelBytes = 0,
    extremal = false,
    externalLabels = false;
  interface Scope {
    nodes: Set<string>;
    children: Map<string, Scope>;
    labels: Record<"headlabel" | "taillabel", number>;
  }
  const visit = (statements: Statement[], scope: Scope): Set<string> => {
    const local = scope.nodes;
    const subgraph = (sub: Subgraph): Set<string> => {
      let nested = sub.id === undefined ? undefined : scope.children.get(sub.id);
      if (!nested) {
        nested = { nodes: new Set(), children: new Map(), labels: { ...scope.labels } };
        if (sub.id !== undefined) scope.children.set(sub.id, nested);
      }
      return visit(sub.statements, nested);
    };
    for (const s of statements) {
      checkBudget?.();
      // AST copies, scope maps and resolved attributes coexist during layout.
      reserve?.(1024);
      if ("attributes" in s)
        for (const [key, value] of Object.entries(s.attributes))
          reserve?.((key.length + value.length) * 16);
      count++;
      if ("attributes" in s) {
        externalLabels ||= Boolean(s.attributes.xlabel);
        if (Number.isFinite(Number(s.attributes.minlen)))
          minlen = Math.max(minlen, Math.round(Number(s.attributes.minlen)));
        if (["min", "max", "source", "sink"].includes(s.attributes.rank ?? "")) extremal = true;
      }
      if (s.kind === "attributes" && s.target === "edge") {
        for (const name of ["headlabel", "taillabel"] as const)
          if (s.attributes[name] !== undefined)
            scope.labels[name] = new TextEncoder().encode(s.attributes[name]).length;
      }
      if (s.kind === "node") {
        nodes.add(s.node.id);
        local.add(s.node.id);
      } else if (s.kind === "subgraph") for (const id of subgraph(s)) local.add(id);
      else if (s.kind === "edge") {
        let previous = 0;
        const bytes = (["headlabel", "taillabel"] as const).reduce(
          (total, name) =>
            total +
            (s.attributes[name] !== undefined
              ? new TextEncoder().encode(s.attributes[name]).length
              : scope.labels[name]),
          0
        );
        const endpoints = s.endpoints.map((end) =>
          Array.isArray(end) ? end.map((node) => node.id) : "kind" in end ? subgraph(end) : [end.id]
        );
        for (const ids of endpoints) {
          const size = Array.isArray(ids) ? ids.length : ids.size;
          labelBytes += previous * size * bytes;
          if (!Number.isSafeInteger(labelBytes) || labelBytes > limits.maxOutputBytes)
            throw new UsageError("endpoint label byte limit exceeded");
          if (labelBytes > limits.maxLayoutCost)
            throw new UsageError("graph layout cost limit exceeded");
          reserve?.(previous * size * 1024);
          edges += previous * size;
          previous = size;
          for (const id of ids) {
            nodes.add(id);
            local.add(id);
          }
          if (edges > limits.maxEdges) throw new UsageError("edge limit exceeded");
        }
      }
      if (nodes.size > limits.maxNodes) throw new UsageError("node limit exceeded");
    }
    return local;
  };
  visit(graph.statements, {
    nodes: new Set(),
    children: new Map(),
    labels: { headlabel: 0, taillabel: 0 }
  });
  const expanded = count + (edges + (extremal ? count * count : 0)) * count * minlen;
  // Each external label tries four positions against nodes and existing labels.
  let cost =
    expanded * expanded + labelBytes + (externalLabels ? 16 * (nodes.size + edges) ** 2 : 0);
  if (circo) cost += 16 * nodes.size ** 2 + 8 * edges;
  if (radial) cost += 32 * (nodes.size + edges) + 4 * nodes.size ** 2;
  if (iterations !== undefined) {
    const count = Number(iterations.value);
    if (!Number.isSafeInteger(count) || count < 0)
      throw new UsageError(`invalid ${iterations.layout} maxiter`);
    cost += iterations.layout === "fdp"
      ? 10 * count * Math.max(1, nodes.size ** 2 + edges)
      : 6 * nodes.size ** 3 + count * Math.max(1, nodes.size ** 2);
  }
  if (sfdpIterations !== undefined) {
    const iterations = Number(sfdpIterations);
    if (!Number.isSafeInteger(iterations) || iterations < 0)
      throw new UsageError("invalid sfdp maxiter");
    // Coarsening at least halves each component. Charge the geometric sum
    // of force, edge and overlap passes before allocating the hierarchy.
    cost += (iterations + 1) * 8 * Math.max(1, nodes.size ** 2);
  }
  if (!Number.isSafeInteger(cost) || cost > limits.maxLayoutCost)
    throw new UsageError("graph layout cost limit exceeded");
  // Expanded dummy vertices, routes, rank arrays and spring matrices coexist.
  reserve?.(expanded * 1024 + nodes.size ** 2 * 64 + labelBytes * 16);
  return cost;
}
/** Deterministic bounded spring layout. All geometry remains in points. */
function spring(
  graph: GraphLayout,
  noLayout: number,
  inputScale: number,
  checkBudget?: () => void
) {
  const nodes = graph.nodes,
    n = nodes.length;
  const { positions, preserve } = neatoPositions(graph, noLayout, inputScale, checkBudget);
  if (preserve) return positions;
  const occupied = new Set<string>();
  for (const position of positions) {
    while (occupied.has(`${position.x},${position.y}`))
      position.x += Math.max(1, Math.abs(position.x) * Number.EPSILON);
    occupied.add(`${position.x},${position.y}`);
  }
  // Uniformly expand the spring positions enough to separate every node box.
  // This preserves the force layout and has a bounded quadratic cost.
  let expansion = 1;
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      checkBudget?.();
      const dx = Math.abs(positions[i]!.x - positions[j]!.x);
      const dy = Math.abs(positions[i]!.y - positions[j]!.y);
      expansion = Math.max(
        expansion,
        Math.min(
          dx ? ((nodes[i]!.width + nodes[j]!.width) / 2 + 8) / dx : Infinity,
          dy ? ((nodes[i]!.height + nodes[j]!.height) / 2 + 8) / dy : Infinity
        )
      );
    }
  for (const position of positions) {
    position.x *= expansion;
    position.y *= expansion;
  }
  return positions;
}
function plain(g: GraphLayout, invertY: boolean, ports: boolean, origin: Point, height: number): string {
  const x = (value: number) => value - origin.x;
  const y = (value: number) => (invertY ? value : g.height - value) - origin.y;
  const quote = (s: string) => JSON.stringify(s),
    inch = (n: number) => String(Number((n / 72).toFixed(5)));
  const endpoint = (node: NodeRef, attribute: string | undefined) =>
    quote(
      ports
        ? [node.id, [node.port, node.compass].filter(Boolean).join(":") || attribute]
            .filter(Boolean)
            .join(":")
        : node.id
    );
  return [
    `graph ${graphOutputSize(g).scale} ${inch(x(g.width))} ${inch(height)}`,
    ...g.nodes.map(
      (n) =>
        `node ${quote(n.id)} ${inch(x(n.x))} ${inch(y(n.y))} ${inch(n.width)} ${inch(n.height)} ${quote(n.attributes.label ?? n.id)} ${quote(n.attributes.style ?? "solid")} ${quote(n.attributes.shape ?? "ellipse")} ${quote(n.attributes.color ?? "black")} ${quote(n.attributes.fillcolor ?? "lightgrey")}`
    ),
    ...g.edges.map(
      (e) =>
        `edge ${endpoint(e.tail, e.attributes.tailport)} ${endpoint(e.head, e.attributes.headport)} ${e.points.length} ${e.points.map((p) => `${inch(x(p.x))} ${inch(y(p.y))}`).join(" ")}${e.attributes.label ? ` ${quote(e.attributes.label)} ${inch(x(e.label.x))} ${inch(y(e.label.y))}` : ""} ${quote(e.attributes.style ?? "solid")} ${quote(e.attributes.color ?? "black")}`
    ),
    "stop",
    ""
  ].join("\n");
}
export async function renderGraph(
  source: string | DotGraph,
  format: string,
  layout: string,
  options: LayoutOptions & Pick<GraphvizCommandsOptions, "drawingStyle">,
  limits: GraphvizLimits,
  signal?: AbortSignal,
  invertY = false,
  noLayout = 0,
  inputScale = -1,
  reserve?: (bytes: number) => void
): Promise<Uint8Array> {
  if (format === "gv") format = "dot";
  signal?.throwIfAborted();
  const { checkBudget } = options;
  checkBudget?.();
  // The caller owns these reservations until it retires the rendered bytes.
  // String parsing includes the UTF-8 check, tokens and the resulting AST.
  reserve?.(typeof source === "string" ? 1024 + source.length * 128 : 1024);
  if (typeof source === "string" && new TextEncoder().encode(source).length > limits.maxInputBytes)
    throw new UsageError("input byte limit exceeded");
  const output = (bytes: Uint8Array): Uint8Array => {
    checkBudget?.();
    signal?.throwIfAborted();
    if (bytes.length > limits.maxOutputBytes) throw new UsageError("output byte limit exceeded");
    return bytes;
  };
  if (!["sfdp", "dot", "neato", "fdp", "circo", "osage", "twopi", "nop", "nop1", "nop2", "patchwork"].includes(layout))
    throw new UsageError(`unsupported layout: ${layout} (choose sfdp, dot, neato, fdp, circo, osage, twopi, nop, nop1, nop2 or patchwork)`);
  const ast =
    typeof source === "string"
      ? parseDot(source, options)
      : { ...source, statements: [...source.statements] };
  for (const target of ["edge", "node", "graph"] as const)
    if (options[target])
      ast.statements.unshift({ kind: "attributes", target, attributes: options[target]! });
  const attributes: Record<string, string> = {};
  for (const statement of ast.statements)
    if (statement.kind === "attributes" && statement.target === "graph")
      Object.assign(attributes, statement.attributes);
  layout = attributes.layout || layout;
  if (!["sfdp", "dot", "neato", "fdp", "circo", "osage", "twopi", "nop", "nop1", "nop2", "patchwork"].includes(layout))
    throw new UsageError(`unsupported layout: ${layout} (choose sfdp, dot, neato, fdp, circo, osage, twopi, nop, nop1, nop2 or patchwork)`);
  // Graphviz's nop engines select neato's point-input modes, never its solver.
  if (layout === "nop" || layout === "nop1" || layout === "nop2") {
    noLayout = layout === "nop2" ? 2 : 1;
    layout = "neato";
  }
  const layoutCost = admit(
    ast,
    limits,
    layout === "circo" && !["canon", "dot_json", "xdot_json"].includes(format),
    (layout === "fdp" || (layout === "neato" && !noLayout)) && !["canon", "dot_json", "xdot_json"].includes(format)
      ? { layout, value: attributes.maxiter ?? (layout === "fdp" ? "600" : "200") }
      : undefined,
    reserve,
    checkBudget,
    layout === "sfdp" && !["canon", "dot_json", "xdot_json"].includes(format)
      ? (attributes.maxiter ?? "200")
      : undefined,
    layout === "twopi" && !["canon", "dot_json", "xdot_json"].includes(format)
  );
  // Bound retained fragments, joined UTF-16 text and UTF-8 output together.
  // Converted devices use renderSvg's separate 16 MiB intermediate ceiling.
  reserve?.(
    6 *
      (["tk", "pov", "fig", "pdf", "png", "jpg", "jpeg", "webp"].includes(format)
        ? 16777216 + limits.maxOutputBytes
        : limits.maxOutputBytes)
  );
  signal?.throwIfAborted();
  if (format === "canon")
    return output(new TextEncoder().encode(serializeDot(ast, limits.maxOutputBytes, checkBudget)));
  const layoutOptions = {
    ...(checkBudget ? { checkBudget } : {}),
    // Image maps omit label text; their small output is not its allocation budget.
    maxOutputBytes: ["cmap", "cmapx", "cmapx_np", "imap", "imap_np", "ismap"].includes(format)
      ? limits.maxInputBytes
      : limits.maxOutputBytes,
    maxLayoutCost: limits.maxLayoutCost - layoutCost
  };
  const inputOnly = format === "dot_json" || format === "xdot_json";
  // Input-only formats retain original node shapes and attributes, before patchwork replaces them.
  const layoutAst = inputOnly && layout === "patchwork"
    ? { ...ast, statements: [...ast.statements, { kind: "attributes" as const, target: "graph" as const, attributes: { layout: "dot" } }] }
    : ast;
  let graph = layoutGraph(layoutAst, {
    ...layoutOptions,
    ...(layout === "patchwork" && !inputOnly ? { graph: { layout } } : {})
  });
  if (format === "dot_json" || format === "xdot_json")
    return output(new TextEncoder().encode(structuredOutput(ast, graph, format)));
  if (layout === "sfdp")
    graph = layoutGraph(ast, { ...layoutOptions, positions: sfdpPositions(graph, checkBudget) });
  const origin = { x: 0, y: 0 };
  let plainHeight: number | undefined;
  if (layout === "circo")
    graph = layoutGraph(ast, { ...layoutOptions, positions: circoPositions(graph, checkBudget) });
  if (layout === "osage") {
    // Keep the upstream packing bounds in geometry output. Painted frames need
    // the usual Graphviz canvas padding on both sides of their strokes.
    if (graph.clusters.length && ["svg", "svg_inline", "pdf", "png", "jpg", "jpeg", "webp"].includes(format))
      graph.attributes.pad ??= "0.0555";
    graph = osageGraph(ast, graph, layoutOptions, reserve);
  }
  if (layout === "fdp") {
    graph = layoutGraph(ast, { ...layoutOptions, positions: fdpPositions(graph, inputScale, checkBudget) });
    if (!graph.nodes.length) { graph.width = 54; graph.height = 36; }
  }
  if (layout === "twopi")
    graph = layoutGraph(ast, { ...layoutOptions, positions: twopiPositions(graph, checkBudget) });
  if ((layout === "fdp" || layout === "twopi") && graph.clusters.length)
    graph = layoutGraph(ast, { ...layoutOptions, positions: clusterPositions(graph, checkBudget) });
  if (layout === "neato") {
    const positions = spring(graph, noLayout, inputScale, checkBudget);
    graph =
      noLayout === 2
        ? positionedGraph(ast, graph, positions, invertY, layoutOptions)
        : layoutGraph(ast, { ...layoutOptions, positions });
    if (
      positions.length &&
      ["true", "yes", "1"].includes(attributes.notranslate?.toLowerCase() ?? "")
    ) {
      // Normal neato coordinates are centered; -n modes preserve input points.
      const center = { x: 0, y: 0 };
      if (!noLayout)
        for (const p of positions) {
          checkBudget?.();
          center.x += p.x / positions.length;
          center.y += p.y / positions.length;
        }
      origin.x = graph.nodes[0]!.x - positions[0]!.x + center.x;
      const top = graph.nodes[0]!.y - positions[0]!.y + center.y;
      plainHeight = top;
      origin.y = invertY ? top : graph.height - top;
      if (invertY && noLayout) {
        // The SVG canvas includes zero even when all supplied positions are shifted.
        // Reflect about the positioned geometry instead of that extra canvas space.
        let minY = Infinity, maxY = -Infinity;
        const include = (y: number, height = 0) => {
          checkBudget?.();
          minY = Math.min(minY, y - height / 2);
          maxY = Math.max(maxY, y + height / 2);
        };
        for (const node of graph.nodes) {
          include(node.y, node.height);
          if (node.xlabel) include(node.xlabel.y, node.xlabel.height);
        }
        for (const cluster of graph.clusters) include(cluster.y + cluster.height / 2, cluster.height);
        for (const edge of graph.edges) {
          for (const point of edge.points) include(point.y);
          for (const spline of edge.splines ?? [])
            for (const marker of spline.markers) include(marker.point.y);
          if (edge.attributes.label && !edge.attributes.style?.includes("invis"))
            include(edge.label.y, labelSize(edge.attributes).height);
          if (edge.xlabel) include(edge.xlabel.y, edge.xlabel.height);
          for (const label of edge.endpointLabels ?? []) include(label.y, label.height);
        }
        origin.y = minY + maxY - top;
      }
    }
  }
  if (layout === "dot" || layout === "osage" || (layout === "neato" && !noLayout))
    routeObstacles(graph, layout, checkBudget);
  if (
    format === "json" ||
    format === "json0" ||
    format === "dot" ||
    format === "xdot" ||
    format === "xdot1.2" ||
    format === "xdot1.4"
  )
    return output(
      new TextEncoder().encode(
        structuredOutput(
          ast,
          graph,
          format,
          invertY,
          layout === "neato" && noLayout === 2,
          limits.maxOutputBytes,
          origin
        )
      )
    );
  if (format === "plain" || format === "plain-ext")
    return output(new TextEncoder().encode(plain(graph, invertY, format === "plain-ext", origin, plainHeight ?? graph.height)));
  if (format === "pic")
    return output(new TextEncoder().encode(pic(graph, limits.maxOutputBytes, checkBudget, reserve)));
  if (["ps", "ps2", "eps"].includes(format))
    return output(
      new TextEncoder().encode(postscript(graph, format, limits.maxOutputBytes, checkBudget))
    );
  if (format === "pov")
    return output(new TextEncoder().encode(pov(graph, limits.maxOutputBytes, checkBudget, reserve)));
  if (format === "tk")
    return output(new TextEncoder().encode(tk(graph, limits.maxOutputBytes, checkBudget, reserve)));
  if (format === "fig")
    return output(new TextEncoder().encode(fig(graph, limits.maxOutputBytes, checkBudget, reserve)));
  if (["cmap", "cmapx", "cmapx_np", "imap", "imap_np", "ismap"].includes(format))
    return output(
      new TextEncoder().encode(imageMap(graph, format, limits.maxOutputBytes, checkBudget))
    );
  const namespace = ' xmlns="http://www.w3.org/2000/svg"';
  if (options.drawingStyle) {
    // The styled string and its byte validation overlap the original SVG.
    reserve?.(4 * (format === "svg_inline" ? limits.maxOutputBytes + namespace.length
      : format === "svg" ? limits.maxOutputBytes : 16777216));
    signal?.throwIfAborted();
  }
  if (format === "svg_inline") {
    // The shared renderer already omits the XML prolog. Upstream inline SVG
    // also omits the root namespace; admit both the original and sliced text.
    reserve?.(2 * limits.maxOutputBytes + 8 * namespace.length);
    const svg = renderSvg(graph, limits.maxOutputBytes + namespace.length, checkBudget, options);
    return output(new TextEncoder().encode(svg.replace(namespace, "")));
  }
  // PDF page dimensions are physical points; dpi only affects SVG and bitmap devices.
  if (format === "pdf") graph.attributes.dpi = "96";
  // Converted devices enforce their byte limit on the encoded output.
  const svg = new TextEncoder().encode(
    renderSvg(graph, format === "svg" ? limits.maxOutputBytes : undefined, checkBudget, options)
  );
  if (format === "svg") return output(svg);
  if (format === "pdf") {
    // SVG parsing, paths, PDF objects and their encoded copies remain live together.
    reserve?.(svg.length * 64 + limits.maxOutputBytes * 2);
    signal?.throwIfAborted();
    return output(
      await (
        await import("safe-bash-svg-engine")
      ).renderSvgDocument(new TextDecoder().decode(svg), "pdf", {
        ...(signal ? { signal } : {}),
        maxNodes: limits.maxNodes * 20,
        maxPixels: limits.maxPixels
      })
    );
  }
  if (!["png", "jpg", "jpeg", "webp"].includes(format))
    throw new UsageError(`unknown format: ${format}`);
  const image = (await import("@poe-code/image-ast")).default;
  const inputOptions = {
    // SVG dimensions already include graph dpi. The decoder converts points
    // to CSS pixels; its default density must not scale those pixels again.
    density: 72,
    ...(checkBudget ? { checkBudget } : {}),
    ...(signal ? { signal } : {})
  };
  // Metadata allocates no raster; apply our limit before entering the decoder.
  const { width, height } = await image(svg, inputOptions).metadata();
  const pixels = width * height;
  if (!Number.isSafeInteger(pixels) || pixels > limits.maxPixels)
    throw new UsageError("raster pixel limit exceeded");
  // Own the converter's RGBA planes, scanlines, codec scratch and encoded copies
  // before rendering; keep them owned until conversion has settled.
  reserve?.(1048576 + pixels * 64);
  signal?.throwIfAborted();
  return output(
    await image(svg, { ...inputOptions, limitInputPixels: limits.maxPixels })
      .toFormat({ id: format === "jpg" ? "jpeg" : format })
      .toBuffer()
  );
}

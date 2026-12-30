import {
  graphOutputSize,
  polygonVertices,
  renderSvg,
  type GraphLayout,
  type Attributes
} from "@poe-code/graphviz-ast";
import { parseXml, type XmlElement } from "@poe-code/xml-ast";
import { Color } from "@kurkle/color";
import { drawing } from "./structured-output.js";
import { edgeMapPolygons } from "./edge-map.js";

const f = (value: number) => String(Math.round(value * 1000) / 1000);
const xml = (character: string) => {
  if (character === "&") return "&amp;";
  if (character === '"') return "&quot;";
  if (character === "<") return "&lt;";
  if (character === ">") return "&gt;";
  return character;
};
const psCharacter = (character: string) => {
  const code = character.codePointAt(0)!;
  if ("()\\".includes(character)) return "\\" + character;
  if (code < 32 || code > 126) return "\\" + (code <= 255 ? code : 63).toString(8).padStart(3, "0");
  return character;
};
const mapUrl = (character: string) =>
  character.codePointAt(0)! <= 32 ? encodeURIComponent(character) : character;
const mapTitle = (character: string) =>
  character === "\n" || character === "\r" ? " " : character;

// Count UTF-8 before retaining bounded chunks, including escaping and newlines.
// Code-point iteration matches TextEncoder's replacement of lone surrogates.
export function vectorLines(maxOutputBytes: number, checkBudget?: () => void) {
  const chunks: string[] = [];
  let bytes = 0;
  const write = (value: string, escape?: (character: string) => string) => {
    checkBudget?.();
    let chunk = "";
    for (const character of value) {
      const escaped = escape ? escape(character) : character;
      for (const c of escaped) {
        const code = c.codePointAt(0)!;
        bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
      }
      if (bytes > maxOutputBytes) throw new RangeError("output byte limit exceeded");
      chunk += escaped;
      if (chunk.length >= 1024) {
        chunks.push(chunk);
        chunk = "";
        checkBudget?.();
      }
    }
    if (chunk) chunks.push(chunk);
  };
  return {
    write,
    push(...lines: string[]) {
      for (const line of lines) {
        write(line);
        write("\n");
      }
    },
    finish() {
      if (!bytes) write("\n");
      checkBudget?.();
      return chunks.join("");
    }
  };
}

/** Vector paths use the same primitives as SVG/xdot; user strings remain literal PS data. */
export function postscript(
  graph: GraphLayout,
  format: string,
  maxOutputBytes = 16777216,
  checkBudget?: () => void
): string {
  const scale = graphOutputSize(graph).scale;
  const width = Math.ceil(graph.width * scale),
    height = Math.ceil(graph.height * scale);
  const lines = vectorLines(maxOutputBytes, checkBudget);
  lines.push(
    `%!PS-Adobe-3.0${format === "eps" ? " EPSF-3.0" : ""}`,
    `%%BoundingBox: 0 0 ${width} ${height}`,
    "%%Pages: 1",
    "%%LanguageLevel: 2",
    "%%EndComments",
    // Fixed font names are never taken from executable user input.
    "/LatinFont { findfont dup length dict begin {1 index /FID ne {def} {pop pop} ifelse} forall /Encoding ISOLatin1Encoding def currentdict end definefont pop } bind def",
    "/Times-Latin /Times-Roman LatinFont",
    "/Helvetica-Latin /Helvetica LatinFont",
    "/Courier-Latin /Courier LatinFont",
    "%%Page: 1 1",
    "gsave",
    `${f(scale)} ${f(scale)} scale`
  );
  const color = (value: string) => {
    const parsed = new Color(value);
    if (!parsed.valid) throw new SyntaxError(`invalid color: ${value}`);
    const c = parsed.rgb;
    return (
      [c.r, c.g, c.b].map((channel) => f((channel / 255) * c.a + 1 - c.a)).join(" ") +
      " setrgbcolor"
    );
  };
  const visit = (element: XmlElement) => {
    checkBudget?.();
    const operations = drawing(element, graph.height, false);
    if (operations.length) {
      lines.push("gsave");
      let pen = "black",
        fill = "black",
        font = "Times-Latin",
        size = 14;
      for (const operation of operations) {
        const op = operation.op;
        if (op === "c") pen = operation.color as string;
        else if (op === "C") fill = operation.color as string;
        else if (op === "F") {
          const face = (operation.face as string).toLowerCase();
          font =
            face.includes("courier") || face.includes("mono")
              ? "Courier-Latin"
              : face.includes("arial") || face.includes("helvetica") || face.includes("sans")
                ? "Helvetica-Latin"
                : "Times-Latin";
          size = operation.size as number;
        } else if (op === "S") {
          const style = operation.style as string;
          if (style.startsWith("setlinewidth("))
            lines.push(`${f(Number(style.slice(13, -1)))} setlinewidth`);
          else if (style === "dotted") lines.push("[1 3] 0 setdash");
          else if (style === "dashed") lines.push("[6 4] 0 setdash");
        } else if (op === "T") {
          const [x, y] = operation.pt as number[];
          lines.push(
            color(pen),
            `/${font} findfont ${f(size)} scalefont setfont`,
            `${f(x!)} ${f(y!)} moveto`
          );
          lines.write("(");
          lines.write(operation.text as string, psCharacter);
          lines.push(") dup stringwidth pop -2 div 0 rmoveto show");
        } else if (op !== "t") {
          lines.push("newpath");
          if (op === "e" || op === "E") {
            const [x, y, rx, ry] = operation.rect as number[];
            lines.push(
              `matrix currentmatrix ${f(x!)} ${f(y!)} translate ${f(rx!)} ${f(ry!)} scale 0 0 1 0 360 arc setmatrix closepath`
            );
          } else {
            const points = operation.points as [number, number][];
            if (!points.length) continue;
            lines.push(`${points[0]!.map(f).join(" ")} moveto`);
            if (op === "b" || op === "B") {
              for (let i = 1; i + 2 < points.length; i += 3)
                lines.push(
                  `${points
                    .slice(i, i + 3)
                    .flat()
                    .map(f)
                    .join(" ")} curveto`
                );
            } else
              for (const point of points.slice(1)) lines.push(`${point.map(f).join(" ")} lineto`);
            if (["P", "p", "B"].includes(op)) lines.push("closepath");
          }
          if (["P", "B", "E"].includes(op) && fill !== "transparent")
            lines.push("gsave", color(fill), "fill grestore");
          if (pen !== "transparent" && pen !== "none") lines.push(color(pen), "stroke");
        }
      }
      lines.push("grestore");
    }
    for (const child of element.children) visit(child);
  };
  visit(parseXml(renderSvg(graph, undefined, checkBudget)));
  lines.push("grestore", "showpage", "%%EOF");
  return lines.finish();
}

/** Map coordinates are raster pixels, matching the same size/dpi settings as PNG. */
export function imageMap(
  graph: GraphLayout,
  format: string,
  maxOutputBytes = 16777216,
  checkBudget?: () => void
): string {
  const output = graphOutputSize(graph);
  const scale = graph.width ? (output.width * 96) / 72 / graph.width : 1;
  const client = format.startsWith("cmap"),
    wrapped = format.startsWith("cmapx");
  const rectangles = format.endsWith("_np") || format === "ismap";
  const name = graph.id ?? "G";
  const lines = vectorLines(maxOutputBytes, checkBudget);
  if (wrapped) {
    lines.write('<map id="');
    lines.write(name, xml);
    lines.write('" name="');
    lines.write(name, xml);
    lines.push('">');
  } else if (format.startsWith("imap")) lines.push("base referer");
  const add = (
    attributes: Attributes,
    graphName: string,
    id: string,
    label: string,
    shape: "rect" | "poly" | "circle",
    points: number[][],
    nodeName?: string,
    edge?: GraphLayout["edges"][number]
  ) => {
    checkBudget?.();
    let href = attributes.href ?? attributes.URL ?? attributes.url ?? "";
    const substitutions: Record<string, string> = {
      "\\\\": "\\",
      "\\N": nodeName ?? label,
      "\\G": graphName,
      "\\L": edge ? (edge.attributes.label ?? "") : label,
      ...(edge && {
        "\\T": edge.tail.id,
        "\\H": edge.head.id,
        "\\E": `${edge.tail.id}${graph.directed ? "->" : "--"}${edge.head.id}`
      })
    };
    href = href.replace(/\\(\\|[NGLTHE])/g, (escape) => substitutions[escape] ?? escape);
    let title = label;
    if (attributes.tooltip !== undefined) {
      title = "";
      const tooltip = attributes.tooltip;
      for (let i = 0; i < tooltip.length; i++) {
        let character = tooltip[i]!;
        if (character === "\\" && i + 1 < tooltip.length) {
          character = tooltip[++i]!;
          if (character === "n" || character === "l") character = "\n";
          else if (character === "r") character = "\r";
        }
        title += character;
      }
      // Graphviz decodes tooltip text before expanding any surviving escapes.
      title = title.replace(/\\(\\|[NGLTHE])/g, (escape) => {
        if (escape === "\\\\") return "\\";
        if (escape === "\\N") return nodeName ?? escape;
        if (escape === "\\L") return attributes.label ?? "";
        if (escape === "\\E") return substitutions[escape] ?? "";
        return substitutions[escape] ?? escape;
      });
    }
    if ((!href && !attributes.tooltip) || attributes.style?.includes("invis")) return;
    if (rectangles && shape === "poly") {
      shape = "rect";
      points = [
        [Math.min(...points.map((p) => p[0]!)), Math.min(...points.map((p) => p[1]!))],
        [Math.max(...points.map((p) => p[0]!)), Math.max(...points.map((p) => p[1]!))]
      ];
    }
    const coords = points.map((point) => point.map((value) => Math.round(value * scale)));
    if (client) {
      lines.write(`<area shape="${shape}"`);
      if (href) {
        lines.write(' href="');
        lines.write(href, xml);
        lines.write('"');
      }
      if (attributes.target) {
        lines.write(' target="');
        lines.write(attributes.target, xml);
        lines.write('"');
      }
      lines.write(' title="');
      lines.write(title, xml);
      lines.write(`" alt="" coords="${coords.flat().join(",")}" id="`);
      lines.write(id, xml);
      lines.push(`"${wrapped ? " /" : ""}>`);
    } else if (href) {
      // Server-map URLs occupy one token; encode whitespace rather than emitting new directives.
      if (format === "ismap") {
        lines.write(`rectangle ${coords.map((p) => `(${p.join(",")})`).join(" ")} `);
        lines.write(href, mapUrl);
        lines.write(" ");
        lines.write(title, mapTitle);
        lines.push("");
      } else {
        lines.write(`${shape} `);
        lines.write(href, mapUrl);
        lines.push(` ${coords.map((p) => p.join(",")).join(" ")}`);
      }
    }
  };
  // More specific regions precede the graph's default link.
  for (const [index, node] of graph.nodes.entries()) {
    checkBudget?.();
    const id = node.attributes.id || `node${index + 1}`;
    const shape = node.attributes.shape ?? "ellipse";
    const vertices = polygonVertices(node.attributes, node.width, node.height);
    if (vertices)
      add(
        node.attributes,
        name,
        id,
        node.attributes.label ?? node.id,
        "poly",
        vertices.map((point) => [node.x + point.x, node.y + point.y]),
        node.id
      );
    else if (["ellipse", "oval", "circle", "doublecircle"].includes(shape)) {
      if (!rectangles && node.width === node.height) {
        add(
          node.attributes,
          name,
          id,
          node.attributes.label ?? node.id,
          "circle",
          [[node.x, node.y, node.width / 2]],
          node.id
        );
        continue;
      }
      const points = Array.from({ length: 20 }, (_, i) => [
        node.x + (node.width / 2) * Math.cos((i * Math.PI) / 10),
        node.y + (node.height / 2) * Math.sin((i * Math.PI) / 10)
      ]);
      add(node.attributes, name, id, node.attributes.label ?? node.id, "poly", points, node.id);
    } else
      add(
        node.attributes,
        name,
        id,
        node.attributes.label ?? node.id,
        "rect",
        [
          [node.x - node.width / 2, node.y - node.height / 2],
          [node.x + node.width / 2, node.y + node.height / 2]
        ],
        node.id
      );
  }
  for (const [index, edge] of graph.edges.entries()) {
    checkBudget?.();
    if (!edge.points.length || edge.attributes.style?.includes("invis")) continue;
    const a = edge.attributes;
    const id = a.id || `edge${index + 1}`;
    // Endpoint/label links take precedence over the general edge link.
    for (const kind of ["head", "tail", "label"] as const) {
      const label = kind === "label" ? a.label : a[`${kind}label`];
      const point =
        kind === "label" ? edge.label : kind === "head" ? edge.points.at(-1) : edge.points[0];
      if (!point || (kind === "label" && !label)) continue;
      const attributes: Attributes = { ...a };
      attributes.href = a[`${kind}href`] ?? a[`${kind}URL`] ?? a.href ?? a.URL ?? "";
      attributes.target = a[`${kind}target`] ?? a.target ?? "";
      attributes.tooltip = a[`${kind}tooltip`] ?? a.tooltip ?? label ?? "";
      const size = Math.max(1, Number(a.fontsize) || 14);
      const halfWidth = label ? label.length * size * 0.35 : 4;
      const halfHeight = label ? size * 0.6 : 4;
      add(
        attributes,
        name,
        `${id}-${kind === "label" ? "label" : `${kind}label`}`,
        label ?? "",
        "rect",
        [
          [point.x - halfWidth, point.y - halfHeight],
          [point.x + halfWidth, point.y + halfHeight]
        ],
        undefined,
        edge
      );
    }
    const attributes: Attributes = {
      ...a,
      href: a.edgehref ?? a.edgeURL ?? a.href ?? a.URL ?? "",
      target: a.edgetarget ?? a.target ?? "",
      tooltip: a.edgetooltip ?? a.tooltip ?? a.label ?? ""
    };
    if (!attributes.href && !attributes.tooltip) continue;
    const regions = rectangles
      ? edge.points.slice(1).map((end, i) => {
          const start = edge.points[i]!;
          return [
            [Math.min(start.x, end.x) - 3, Math.min(start.y, end.y) - 3],
            [Math.max(start.x, end.x) + 3, Math.max(start.y, end.y) + 3]
          ];
        })
      : edgeMapPolygons(edge.path);
    for (const points of regions) {
      add(
        attributes,
        name,
        id,
        edge.attributes.label ?? `${edge.tail.id}${graph.directed ? "->" : "--"}${edge.head.id}`,
        rectangles ? "rect" : "poly",
        points,
        undefined,
        edge
      );
    }
  }
  for (const [index, cluster] of graph.clusters.entries())
    add(
      cluster.attributes,
      cluster.id,
      cluster.attributes.id || `clust${index + 1}`,
      cluster.attributes.label ?? cluster.id,
      "rect",
      [
        [cluster.x, cluster.y],
        [cluster.x + cluster.width, cluster.y + cluster.height]
      ]
    );
  const href = graph.attributes.href ?? graph.attributes.URL ?? graph.attributes.url;
  if (href && !client) {
    lines.write("default ");
    lines.write(href.replace(/\\(\\|[GL])/g, (escape) =>
      escape === "\\\\" ? "\\" : escape === "\\G" ? name : graph.attributes.label ?? name
    ), mapUrl);
    if (format === "ismap") {
      lines.write(" ");
      lines.write(name, mapTitle);
    }
    lines.push("");
  } else
    add(graph.attributes, name, graph.attributes.id || "graph0", name, "rect", [
      [0, 0],
      [graph.width, graph.height]
    ]);
  if (wrapped) lines.push("</map>");
  return lines.finish();
}

/** Graphviz PIC uses point-valued polygon/spline coordinates and inch-valued ellipses. */
export function pic(
  graph: GraphLayout,
  maxOutputBytes = 16777216,
  checkBudget?: () => void,
  reserve?: (bytes: number) => void
): string {
  const lines = vectorLines(maxOutputBytes, checkBudget);
  const scale = graphOutputSize(graph).scale;
  const width = Math.ceil(graph.width * scale) / 72;
  const height = Math.ceil(graph.height * scale) / 72;
  const fontScale =
    width > 0 ? 10 ** (Math.log10(width) + 3 - Math.trunc(Math.log10(width))) : 1000;
  lines.push(
    '.\\" Save point size and font',
    ".nr .S \\n(.s",
    ".nr DF \\n(.f",
    `.PS ${width.toFixed(5)} ${height.toFixed(5)}`,
    `.nr SF ${fontScale.toFixed(0)}`,
    `scalethickness = ${fontScale.toFixed(0)}`,
    // Graphviz's PIC device accommodates GNU, DWB 2 and 10th Edition dialects.
    "boxrad=2.0",
    "scale=1.0",
    "if boxrad > 1.0 && dashwid < 0.075 then X",
    "fillval=1; define fill Y Y; define solid Y Y; define reset Y scale=1.0 Y;",
    "X",
    "reset",
    "if fillval > 0.4 then X",
    "define setfillval Y fillval = 1 - Y; define bold Y thickness 2 Y;",
    "X else Z",
    "define setfillval Y fillval = Y; define bold Y Y; define filled Y fill Y;",
    "Z",
    "arrowhead=7; boxrad=0; linethick=0; oldlinethick=linethick",
    `maxpsht=${height.toFixed(6)}; maxpswid=${width.toFixed(6)}`,
    "Dot: [",
    "define attrs0 % %; define unfilled % %; define rounded % %; define diagonals % %"
  );
  const fonts: Record<string, string> = {
    "AvantGarde-Demi": "AB",
    "AvantGarde-BookOblique": "AI",
    "AvantGarde-Book": "AR",
    "AvantGarde-DemiOblique": "AX",
    "Times-Bold": "B",
    "Times-BoldItalic": "BI",
    "Times-Italic": "I",
    "Times-Roman": "R",
    Times: "R",
    "Courier-Bold": "CB",
    Courier: "CO",
    "Courier-Oblique": "CI",
    "Courier-BoldOblique": "CX",
    Helvetica: "H",
    "Helvetica-Bold": "HB",
    "Helvetica-Oblique": "HI",
    "Helvetica-BoldOblique": "HX",
    "Helvetica-Narrow": "Hr",
    "Helvetica-Narrow-Bold": "Hb",
    "Helvetica-Narrow-Oblique": "Hi",
    "Helvetica-Narrow-BoldOblique": "Hx",
    "Bookman-Demi": "KB",
    "Bookman-LightItalic": "KI",
    "Bookman-Light": "KR",
    "Bookman-DemiItalic": "KX",
    "NewCenturySchlbk-Bold": "NB",
    "NewCenturySchlbk-Italic": "NI",
    "NewCenturySchlbk-Roman": "NR",
    "NewCenturySchlbk-BoldItalic": "NX",
    "Palatino-Roman": "PA",
    "Palatino-Bold": "PB",
    "Palatino-Italic": "PI",
    "Palatino-BoldItalic": "PX",
    Symbol: "S",
    ZapfDingbats: "ZD"
  };
  const point = (p: number[]) => `(${Math.round(p[0]! * scale)}, ${Math.round(p[1]! * scale)})`;
  const literal = (character: string) => {
    if (character === '"') return "\\(dq";
    if (character === "\\") return "\\e";
    return character.codePointAt(0)! < 32 ? " " : character;
  };
  const visit = (element: XmlElement) => {
    checkBudget?.();
    let font = "R",
      size = 14;
    for (const operation of drawing(element, graph.height, false)) {
      checkBudget?.();
      const op = operation.op;
      if (op === "F") {
        let face = (operation.face as string).split(",")[0]!.trim();
        while (!fonts[face] && face.includes("-")) face = face.slice(0, face.lastIndexOf("-"));
        font = fonts[face] ?? "R";
        size = operation.size as number;
      } else if (op === "T") {
        if (!operation.text) continue;
        const [x, y] = operation.pt as number[];
        const textWidth = operation.width as number;
        lines.push(
          `.ft ${font}`,
          `.ps ${Math.max(1, Math.trunc(size))}*\\n(SFu/${fontScale.toFixed(0)}u`
        );
        lines.write('"');
        lines.write(operation.text as string, literal);
        // Retain the PIC device's text baseline/centering convention.
        lines.push(
          `" at (${((x! - textWidth / 2) * scale + textWidth / 144).toFixed(5)},${(y! * scale + size / 216).toFixed(5)});`
        );
      } else if (op === "e" || op === "E") {
        const [x, y, rx, ry] = operation.rect as number[];
        const inch = (value: number) => ((value * scale) / 72).toFixed(5);
        lines.push(
          `ellipse attrs0 ${op === "E" ? "fill " : ""}wid ${inch(2 * rx!)} ht ${inch(2 * ry!)} at (${inch(x!)},${inch(y!)});`
        );
      } else if (["p", "P", "L", "b", "B"].includes(op)) {
        const points = operation.points as [number, number][];
        if (!points.length) continue;
        lines.write(`move to ${point(points[0]!)}`);
        if (op === "b" || op === "B") {
          // Upstream samples each cubic six times, then emits PIC spline primitives.
          for (let i = 0; i + 3 < points.length; i += 3) {
            for (let step = 1; step <= 6; step++) {
              const t = step / 6,
                u = 1 - t;
              const p = [0, 1].map(
                (axis) =>
                  u ** 3 * points[i]![axis]! +
                  3 * u ** 2 * t * points[i + 1]![axis]! +
                  3 * u * t ** 2 * points[i + 2]![axis]! +
                  t ** 3 * points[i + 3]![axis]!
              );
              lines.write(`; spline to ${point(p)}`);
            }
          }
        } else {
          for (const p of points.slice(1)) lines.write(`; line to ${point(p)}`);
          if (op !== "L") lines.write(`; line to ${point(points[0]!)}`);
        }
        lines.push("");
      }
    }
    for (const child of element.children) visit(child);
  };
  // Reserve the bounded UTF-16 intermediate before rendering, then its parsed tree
  // and drawing operations before parsing. The caller owns both until render ends.
  reserve?.(16777216 * 2);
  const svg = renderSvg(graph, 16777216, checkBudget);
  reserve?.(svg.length * 64);
  visit(parseXml(svg));
  lines.push("]", ".PE", ".ps \\n(.S", ".ft \\n(DF");
  return lines.finish();
}

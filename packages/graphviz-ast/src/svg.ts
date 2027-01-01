import { radialGradient } from "./radial.js";
import { graphvizColor } from "./colors.js";
import { decoration } from "./decorate.js";
import { graphOutputSize } from "./output-size.js";
import { formatNumber as f } from "./numbers.js";
import { isHtmlId, type Attributes } from "./dot.js";
import { arrow } from "./arrows.js";
import { htmlLabel } from "./html-label.js";
import { polygonVertices } from "./polygons.js";
import { wedges } from "./wedges.js";
import { escapeXml as escape, hyperlink } from "./xml.js";
import type { GraphLayout, LayoutNode, Point } from "./layout.js";
import { labelSize, labelTextLines, nodePeripheries, numeric, pair, recordFields, textWidth, type RecordField } from "./metrics.js";
function style(a: Attributes, filled = false): string {
  const parts = [
    `fill="${escape(filled || a.style?.split(",").some(style => ["filled", "radial"].includes(style.trim())) ? graphvizColor(a.fillcolor ?? "lightgrey", a.colorscheme) : "none")}"`,
    `stroke="${escape(graphvizColor(a.color ?? "black", a.colorscheme))}"`
  ];
  if (a.penwidth) parts.push(`stroke-width="${f(numeric(a.penwidth, 1))}"`);
  else if (a.style?.split(",").some(value => value.trim() === "bold")) parts.push('stroke-width="2"');
  if (a.style?.includes("dashed")) parts.push('stroke-dasharray="5,3"');
  if (a.style?.includes("dotted")) parts.push('stroke-dasharray="1,3"');
  return parts.join(" ");
}
function text(label: string, x: number, y: number, a: Attributes, id = "", key = "label"): string {
  if (isHtmlId(a, key, label)) {
    const box = htmlLabel(label, a);
    return box.render(x - box.width / 2, y - box.height / 2);
  }
  const size = numeric(a.fontsize, 14, 1);
  const lines = labelTextLines(label, id);
  const width = Math.max(...lines.map((line) => textWidth(line.text, size, a.fontname)));
  return lines
    .map(
      (line, i) =>
        `<text xml:space="preserve" textLength="${f(textWidth(line.text, size, a.fontname))}" lengthAdjust="spacingAndGlyphs" text-anchor="${line.anchor}" x="${f(x + (line.anchor === "start" ? -width / 2 : line.anchor === "end" ? width / 2 : 0))}" y="${f(y + (i - (lines.length - 1) / 2) * size * 1.2 + size * 0.35)}" font-family="${escape(a.fontname ?? "Times,serif")}" font-size="${f(size)}" fill="${escape(graphvizColor(a.fontcolor ?? "black", a.colorscheme))}">${escape(line.text)}</text>`
    )
    .join("");
}
function shape(node: LayoutNode): string {
  const count = nodePeripheries(node.attributes);
  return Array.from({ length: Math.max(1, count) }, (_, i) => {
    const inset = Math.max(0, count - i - 1) * 8;
    const attributes = { ...node.attributes };
    if (!count) attributes.color = "none";
    if (i) {
      attributes.fillcolor = "none";
      if (attributes.style) attributes.style = attributes.style.split(",").filter(value => !["striped", "wedged", "diagonals"].includes(value.trim())).join(",");
    }
    return outline({ ...node, attributes, width: node.width - inset, height: node.height - inset });
  }).join("");
}
function outline(node: LayoutNode): string {
  const { x, y, width: w, height: h, attributes: a } = node;
  const s = a.shape ?? "ellipse";
  const left = x - w / 2;
  const top = y - h / 2;
  const right = x + w / 2;
  const bottom = y + h / 2;
  if (["box", "rect", "rectangle", "square"].includes(s) &&
      a.style?.split(",").some(value => value.trim() === "striped")) {
    let offset = 0;
    const stripes = stripeColors(a.fillcolor ?? "lightgrey").map(([color, weight]) => {
      const stripe = `<rect ${style({ ...a, fillcolor: color, penwidth: "0.5" }, true)} x="${f(left + w * offset)}" y="${f(top)}" width="${f(w * weight)}" height="${f(h)}"/>`;
      offset += weight;
      return stripe;
    }).join("");
    return stripes + `<rect ${style({ ...a, fillcolor: "none" })} x="${f(left)}" y="${f(top)}" width="${f(w)}" height="${f(h)}"/>`;
  }
  const wedged = ["ellipse", "oval", "circle", "doublecircle"].includes(s)
    && a.style?.split(",").some(value => value.trim() === "wedged")
    && a.fillcolor?.includes(":");
  const diagonals = a.style?.split(",").some(value => value.trim() === "diagonals");
  const marks = (segments: Point[][]) => diagonals ? segments.map(points =>
    `<polyline ${style({ ...a, fillcolor: "none" })} points="${points.map(p => `${f(p.x)},${f(p.y)}`).join(" ")}"/>`
  ).join("") : "";
  const corners = (points: Point[]) => {
    if (!diagonals) return "";
    const inset = Math.min(12, ...points.map((p, i) => {
      const next = points[(i + 1) % points.length]!;
      return Math.hypot(next.x - p.x, next.y - p.y) / 3;
    }));
    return marks(points.map((point, i) =>
      [points[(i + points.length - 1) % points.length]!, points[(i + 1) % points.length]!].map(other => {
        const dx = other.x - point.x, dy = other.y - point.y;
        const fraction = inset / Math.hypot(dx, dy);
        return { x: point.x + dx * fraction, y: point.y + dy * fraction };
      })
    ));
  };
  const path = (d: string) => `<path ${style(a)} d="${d}"/>`;
  const polygon = (points: Point[]) =>
    `<polygon ${style(a)} points="${points.map((p) => `${f(p.x)},${f(p.y)}`).join(" ")}"/>` + corners(points);
  const rect = (radius = 0) =>
    `<rect ${style(a)} x="${f(left)}" y="${f(top)}" width="${f(w)}" height="${f(h)}"${radius && !diagonals ? ` rx="${f(radius)}"` : ""}/>` + corners([
      { x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }
    ]);
  const ellipse = (rx: number, ry: number) =>
    `<ellipse ${style(wedged ? { ...a, fillcolor: "none" } : a)} cx="${f(x)}" cy="${f(y)}" rx="${f(rx)}" ry="${f(ry)}"/>` + marks([-1, 1].map(sign => [
      { x: x - rx * Math.sqrt(7) / 4, y: y + sign * ry * 3 / 4 },
      { x: x + rx * Math.sqrt(7) / 4, y: y + sign * ry * 3 / 4 }
    ]));
  if (s === "plaintext" || s === "none" || s === "plain") return "";
  if (["ellipse", "oval", "circle", "doublecircle"].includes(s)) return (wedged ? wedges(node) : "") + ellipse(w / 2, h / 2);
  const vertices = polygonVertices(a, w, h);
  if (vertices) return polygon(vertices.map(p => ({ x: x + p.x, y: y + p.y })));
  if (s === "cylinder") {
    const arc = Math.min(10, h / 5);
    return (
      path(
        `M${f(left)},${f(top + arc)}C${f(left)},${f(top - arc / 3)} ${f(right)},${f(top - arc / 3)} ${f(right)},${f(top + arc)}L${f(right)},${f(bottom - arc)}C${f(right)},${f(bottom + arc / 3)} ${f(left)},${f(bottom + arc / 3)} ${f(left)},${f(bottom - arc)}Z`
      ) +
      path(
        `M${f(left)},${f(top + arc)}C${f(left)},${f(top + arc * 2)} ${f(right)},${f(top + arc * 2)} ${f(right)},${f(top + arc)}`
      )
    );
  }
  if (s === "folder" || s === "tab")
    return polygon([
      { x: left, y: top + 8 },
      { x: left, y: top },
      { x: left + w * 0.35, y: top },
      { x: left + w * 0.35 + 8, y: top + 8 },
      { x: right, y: top + 8 },
      { x: right, y: bottom },
      { x: left, y: bottom }
    ]);
  if (s === "note")
    return (
      polygon([
        { x: left, y: top },
        { x: right - 10, y: top },
        { x: right, y: top + 10 },
        { x: right, y: bottom },
        { x: left, y: bottom }
      ]) +
      path(`M${f(right - 10)},${f(top)}L${f(right - 10)},${f(top + 10)}L${f(right)},${f(top + 10)}`)
    );
  if (s === "component")
    return (
      rect() +
      `<rect ${style(a)} x="${f(left - 4)}" y="${f(top + h * 0.2)}" width="8" height="${f(h * 0.2)}"/><rect ${style(a)} x="${f(left - 4)}" y="${f(top + h * 0.6)}" width="8" height="${f(h * 0.2)}"/>`
    );
  if (["box", "rect", "rectangle", "square", "record", "Mrecord"].includes(s))
    return rect(s === "Mrecord" || a.style?.includes("rounded") ? 8 : 0);
  throw new SyntaxError(`Unsupported DOT shape: ${s}`);
}
function stripeColors(value: string): [string, number][] {
  const colors: [string, number][] = value.split(":").map(part => {
    const [color, weight] = part.split(";");
    return [color!, weight === undefined ? 0 : Number(weight)];
  });
  if (colors.some(([, weight]) => !Number.isFinite(weight) || weight < 0)) return [];
  let remaining = 1;
  const unweighted = colors.filter(([, weight]) => weight === 0).length;
  for (const color of colors) {
    color[1] = Math.min(color[1], remaining);
    remaining -= color[1];
  }
  if (unweighted) {
    for (const color of colors) if (color[1] === 0) color[1] = remaining / unweighted;
  } else {
    colors.at(-1)![1] += remaining;
  }
  return colors.filter(([, weight]) => weight > 0);
}
function linearGradient(node: LayoutNode, id: string): string {
  const a = node.attributes;
  if (!a.style?.includes("filled") || !a.fillcolor?.includes(":")) return "";
  if (a.style.split(",").some(style => ["striped", "wedged", "radial"].includes(style.trim()))) return "";
  if (["none", "plaintext", "plain"].includes(a.shape ?? "")) return "";
  // Graphviz linear fills use only the first two colors, even for longer lists.
  const [first, second] = a.fillcolor.split(":", 2);
  const angle = (numeric(a.gradientangle, 0) % 360) * Math.PI / 180;
  const dx = node.width / 2 * Math.cos(angle);
  const dy = node.height / 2 * Math.sin(angle);
  return `<defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${f(node.x - dx)}" y1="${f(node.y + dy)}" x2="${f(node.x + dx)}" y2="${f(node.y - dy)}"><stop offset="0" stop-color="${escape(graphvizColor(first || "black", a.colorscheme))}"/><stop offset="1" stop-color="${escape(graphvizColor(second || "black", a.colorscheme))}"/></linearGradient></defs>`;
}
function record(node: LayoutNode, horizontal: boolean): string {
  const walk = (
    fields: RecordField[],
    x: number,
    y: number,
    w: number,
    h: number,
    horizontal: boolean
  ): string =>
    fields
      .map((field, i) => {
        const width = horizontal ? w / fields.length : w;
        const height = horizontal ? h : h / fields.length;
        const left = x + (horizontal ? i * width : 0);
        const top = y + (horizontal ? 0 : i * height);
        const divider = i
          ? `<path fill="none" stroke="${escape(graphvizColor(node.attributes.color ?? "black", node.attributes.colorscheme))}" d="M${f(left)},${f(top)}L${f(horizontal ? left : left + width)},${f(horizontal ? top + height : top)}"/>`
          : "";
        return (
          divider +
          (field.children
            ? walk(field.children, left, top, width, height, !horizontal)
            : text(field.label, left + width / 2, top + height / 2, node.attributes, node.id))
        );
      })
      .join("");
  return walk(
    recordFields(node.attributes.label ?? node.id),
    node.x - node.width / 2,
    node.y - node.height / 2,
    node.width,
    node.height,
    horizontal
  );
}
const identityDrawingStyle = Object.freeze({ styleSvg: (svg: string) => svg });

export interface SvgRenderOptions {
  readonly drawingStyle?: { readonly styleSvg: (svg: string) => string };
}

/** Render geometry without platform fonts, DOM or native Graphviz. */
export function renderSvg(
  layout: GraphLayout,
  maxOutputBytes = 16 * 1024 * 1024,
  checkBudget?: () => void,
  options: SvgRenderOptions = {}
): string {
  checkBudget?.();
  const [px, py] = layout.attributes.layout === "patchwork" ? pair(layout.attributes.pad, 0.0555) : [0, 0];
  const width = layout.width + px! * 144, height = layout.height + py! * 144;
  const output = graphOutputSize({ ...layout, width, height });
  const content: string[] = [];
  let bytes = 0;
  const encoder = new TextEncoder();
  const links = (attributes: Attributes, names: Record<string, string>): string | undefined => {
    const href = attributes.href ?? attributes.URL ?? attributes.url;
    if (!href?.includes("\\")) return href;
    let expanded = "";
    let start = 0;
    for (const match of href.matchAll(/\\(\\|[GNTHEL])/g)) {
      checkBudget?.();
      const key = match[1]!;
      const value = key === "\\" ? "\\" : names[key] ?? match[0];
      // Bound each replacement before allocating an amplified destination.
      if (expanded.length + match.index - start + value.length > maxOutputBytes)
        throw new RangeError("output byte limit exceeded");
      expanded += href.slice(start, match.index) + value;
      start = match.index + match[0].length;
    }
    if (expanded.length + href.length - start > maxOutputBytes)
      throw new RangeError("output byte limit exceeded");
    return expanded + href.slice(start);
  };
  const G = layout.id ?? "G";
  const graphLinks = links(layout.attributes, { G, L: layout.attributes.label ?? "" });
  const append = (fragment: string) => {
    checkBudget?.();
    bytes += encoder.encode(fragment).length;
    if (bytes > maxOutputBytes) throw new RangeError("output byte limit exceeded");
    content.push(fragment);
  };
  append(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${f(output.width)}pt" height="${f(output.height)}pt" viewBox="${f(-px! * 72)} ${f(-py! * 72)} ${f(width)} ${f(height)}"><g class="graph"><title>${escape(layout.id ?? "G")}</title>`
  );
  if (layout.attributes.bgcolor)
    append(
      hyperlink(
        `<rect x="0" y="0"${px || py ? ` transform="translate(${f(-px! * 72)} ${f(-py! * 72)})"` : ""} width="${f(width)}" height="${f(height)}" fill="${escape(graphvizColor(layout.attributes.bgcolor, layout.attributes.colorscheme))}"/>`,
        layout.attributes,
        graphLinks
      )
    );
  for (const c of [...layout.clusters].reverse()) {
    checkBudget?.();
    const clusterLinks = links(c.attributes, { G: c.id, L: c.attributes.label ?? "" });
    append(
      `<g class="cluster"><title>${escape(c.id)}</title>${hyperlink(`<rect ${style(c.attributes)} x="${f(c.x)}" y="${f(c.y)}" width="${f(c.width)}" height="${f(c.height)}"${c.attributes.style?.split(",").some(value => value.trim() === "rounded") ? ' rx="8"' : ""}/>${c.attributes.label ? text(c.attributes.label, c.x + c.width / 2, c.y + labelSize(c.attributes).height / 2 + 6, c.attributes) : ""}`, c.attributes, clusterLinks)}</g>`
    );
  }
  for (const e of layout.edges) {
    checkBudget?.();
    if (!e.points.length || e.attributes.style?.includes("invis")) continue;
    const T = e.tail.id;
    const H = e.head.id;
    const edgeLinks = links(e.attributes, { G, T, H, E: T + (layout.directed ? "->" : "--") + H, L: e.attributes.label || String.raw`\L` });
    append(
      `<g class="edge"><title>${escape(e.tail.id)}${layout.directed ? "-&gt;" : "--"}${escape(e.head.id)}</title>`
    );
    if (e.path) {
      append(
        hyperlink(
          `<path ${style({ ...e.attributes, fillcolor: "none" })} d="${e.path}"/>`,
          e.attributes,
          edgeLinks
        )
      );
      const head =
        ((layout.directed && e.attributes.dir !== "none" && e.attributes.dir !== "back") ||
          e.attributes.dir === "both" ||
          e.attributes.dir === "forward") &&
        e.attributes.arrowhead !== "none";
      const tail =
        (e.attributes.dir === "back" || e.attributes.dir === "both") &&
        e.attributes.arrowtail !== "none";
      if (e.splines) {
        for (const spline of e.splines) {
          for (const marker of spline.markers) {
            const isHead = marker.kind === "e";
            if (!(isHead ? head : tail)) continue;
            const kind = isHead ? "arrowhead" : "arrowtail";
            const previous = isHead ? spline.points.at(-1)! : spline.points[0]!;
            append(
              `<g class="${kind}">${hyperlink(arrow(marker.point, previous, e.attributes, e.attributes[kind]), e.attributes, edgeLinks)}</g>`
            );
          }
        }
      } else {
        if (head)
          append(
            `<g class="arrowhead">${hyperlink(arrow(e.points.at(-1)!, e.points.at(-2)!, e.attributes, e.attributes.arrowhead), e.attributes, edgeLinks)}</g>`
          );
        if (tail)
          append(
            `<g class="arrowtail">${hyperlink(arrow(e.points[0]!, e.points[1]!, e.attributes, e.attributes.arrowtail), e.attributes, edgeLinks)}</g>`
          );
      }
    }
    const connector = decoration(e);
    if (connector.length)
      append(hyperlink(
        `<polyline fill="none" stroke="${escape(graphvizColor(e.attributes.color ?? "black", e.attributes.colorscheme))}" points="${connector.map(p => `${f(p.x)},${f(p.y)}`).join(" ")}"/>`,
        e.attributes,
        edgeLinks
      ));
    if (e.attributes.label)
      append(
        hyperlink(text(e.attributes.label, e.label.x, e.label.y, e.attributes), e.attributes, edgeLinks)
      );
    if (e.xlabel)
      append(hyperlink(text(e.attributes.xlabel!, e.xlabel.x, e.xlabel.y, e.attributes, "", "xlabel"), e.attributes, edgeLinks));
    for (const label of e.endpointLabels ?? [])
      append(hyperlink(text(label.attributes.label!, label.x, label.y, label.attributes), e.attributes, edgeLinks));
    append("</g>");
  }
  for (const [index, n] of layout.nodes.entries()) {
    checkBudget?.();
    if (n.attributes.style?.includes("invis")) continue;
    const nodeLinks = links(n.attributes, { G, N: n.id, L: n.attributes.label ?? n.id });
    const id = `node-gradient-${index}`;
    const gradient = radialGradient(n, id) ?? linearGradient(n, id);
    if (gradient) append(gradient);
    const painted = gradient ? { ...n, attributes: { ...n.attributes, fillcolor: `url(#${id})` } } : n;
    let label = n.attributes.shape === "record" || n.attributes.shape === "Mrecord"
      ? record(n, layout.attributes.rankdir !== "LR" && layout.attributes.rankdir !== "RL")
      : text(n.attributes.label ?? n.id, n.x, n.y, n.attributes, n.id);
    if (layout.attributes.layout === "patchwork") {
      // Tile areas encode data; fit the complete label without changing those areas.
      const size = labelSize({ ...n.attributes, label: n.attributes.label ?? n.id });
      const scale = Math.min(1, n.width * 0.8 / Math.max(1, size.width), n.height * 0.8 / Math.max(1, size.height));
      if (scale < 1)
        label = `<g transform="translate(${f(n.x)} ${f(n.y)}) scale(${scale})">${text(n.attributes.label ?? n.id, 0, 0, n.attributes, n.id)}</g>`;
    }
    append(
      `<g class="node"><title>${escape(n.id)}</title>${hyperlink(shape(painted), n.attributes, nodeLinks)}${hyperlink(label, n.attributes, nodeLinks)}${n.xlabel ? hyperlink(text(n.attributes.xlabel!, n.xlabel.x, n.xlabel.y, n.attributes, n.id, "xlabel"), n.attributes, nodeLinks) : ""}</g>`
    );
  }
  if (layout.attributes.label)
    append(
      hyperlink(
        text(
          layout.attributes.label,
          layout.width / 2,
          layout.height -
            (isHtmlId(layout.attributes, "label", layout.attributes.label)
              ? htmlLabel(layout.attributes.label, layout.attributes).height / 2 + 6
              : 12),
          layout.attributes
        ),
        layout.attributes,
        graphLinks
      )
    );
  append("</g></svg>");
  const svg = content.join("");
  const drawingStyle = options.drawingStyle ?? identityDrawingStyle;
  checkBudget?.();
  const styled = drawingStyle.styleSvg(svg);
  checkBudget?.();
  if (styled === svg) return svg;
  if (styled.length > maxOutputBytes || encoder.encode(styled).length > maxOutputBytes)
    throw new RangeError("output byte limit exceeded");
  return styled;
}

import { graphvizColor } from "./colors.js";
import type { Attributes } from "./dot.js";
import type { Point } from "./layout.js";
import { numeric } from "./metrics.js";
import { finite, formatNumber as f } from "./numbers.js";
import { escapeXml } from "./xml.js";

/** DOT arrow grammar: up to four primitives, each with open/left/right modifiers. */
export function arrow(
  point: Point,
  previous: Point,
  attributes: Attributes,
  name = "normal"
): string {
  const aliases: Record<string, string> = {
    empty: "onormal",
    invempty: "oinv",
    open: "vee",
    halfopen: "lvee"
  };
  name = aliases[name] ?? name;
  const size = finite(numeric(attributes.arrowsize, 1) * 10);
  const length = Math.hypot(point.x - previous.x, point.y - previous.y) || 1;
  const dx = (point.x - previous.x) / length,
    dy = (point.y - previous.y) / length;
  const color = escapeXml(graphvizColor(attributes.color ?? "black", attributes.colorscheme));
  let offset = 0;
  const xy = (x: number, y: number) =>
    `${f(point.x + ((x - offset) * dx - y * dy) * size)},${f(point.y + ((x - offset) * dy + y * dx) * size)}`;
  const parts: string[] = [];
  while (name) {
    if (parts.length === 4) throw new RangeError("DOT arrows support at most four shapes");
    let open = false,
      side = "";
    while (name && "olr".includes(name[0]!)) {
      if (name[0] === "o") open = true;
      else side = name[0]!;
      name = name.slice(1);
    }
    const primitive = [
      "normal",
      "diamond",
      "icurve",
      "curve",
      "crow",
      "none",
      "box",
      "dot",
      "inv",
      "tee",
      "vee"
    ].find((p) => name.startsWith(p));
    if (!primitive) throw new SyntaxError(`Unsupported DOT arrow: ${name}`);
    name = name.slice(primitive.length);
    const low = side === "l" ? 0 : -0.4;
    const high = side === "r" ? 0 : 0.4;
    const style = `fill="${open || primitive === "curve" || primitive === "icurve" ? "none" : color}" stroke="${color}" stroke-width="${f(numeric(attributes.penwidth, 1))}"`;
    let geometry = "";
    const polygon = (points: [number, number][]) =>
      `<polygon ${style} points="${points.map(([x, y]) => xy(x, y)).join(" ")}"/>`;
    if (primitive === "normal")
      geometry = polygon([
        [0, 0],
        [-1, low],
        [-1, high]
      ]);
    else if (primitive === "inv")
      geometry = polygon([
        [-1, 0],
        [0, high],
        [0, low]
      ]);
    else if (primitive === "diamond")
      geometry = polygon([
        [0, 0],
        [-0.6, low],
        [-1.2, 0],
        [-0.6, high]
      ]);
    else if (primitive === "box")
      geometry = polygon([
        [0, low],
        [-0.8, low],
        [-0.8, high],
        [0, high]
      ]);
    else if (primitive === "dot") {
      if (!side) {
        const [cx, cy] = xy(-0.4, 0).split(",");
        geometry = `<ellipse ${style} cx="${cx}" cy="${cy}" rx="${f(size * 0.4)}" ry="${f(size * 0.4)}"/>`;
      } else {
        const y = side === "l" ? 0.4 : -0.4;
        geometry = `<path ${style} d="M${xy(0, 0)}C${xy(0, y * 0.5523)} ${xy(-0.1791, y)} ${xy(-0.4, y)}C${xy(-0.6209, y)} ${xy(-0.8, y * 0.5523)} ${xy(-0.8, 0)}Z"/>`;
      }
    } else if (primitive === "tee")
      geometry = polygon([
        [-0.1, low],
        [-0.3, low],
        [-0.3, high],
        [-0.1, high]
      ]);
    else if (primitive === "vee")
      geometry = polygon([
        [0, 0],
        [-1, low],
        [-0.6, 0],
        [-1, high]
      ]);
    else if (primitive === "crow")
      geometry = polygon([
        [-1, 0],
        [0, low],
        [-0.4, 0],
        [0, high]
      ]);
    else if (primitive === "curve" || primitive === "icurve") {
      const x = primitive === "curve" ? 0 : -0.6;
      const control = primitive === "curve" ? -0.8 : 0.2;
      geometry = `<path ${style} d="M${xy(x, low)}C${xy((x + 2 * control) / 3, low / 3)} ${xy((x + 2 * control) / 3, high / 3)} ${xy(x, high)}"/>`;
    }
    parts.push(geometry);
    offset +=
      primitive === "diamond"
        ? 1.2
        : primitive === "dot" || primitive === "box"
          ? 0.8
          : primitive === "tee"
            ? 0.5
            : 1;
  }
  return parts.join("");
}

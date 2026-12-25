import { graphvizColor } from "./colors.js";
import { formatNumber as f } from "./numbers.js";
import { escapeXml as escape } from "./xml.js";
import type { LayoutNode } from "./layout.js";

export function wedges({ x, y, width, height, attributes: a }: LayoutNode): string {
  const colors = (a.fillcolor ?? "").split(":").map(entry => {
    const [color, weight] = entry.split(";");
    return { color: color!, weight: weight === undefined ? 0 : Number(weight) };
  });
  if (colors.some(c => !Number.isFinite(c.weight) || c.weight < 0)) return "";
  const total = colors.reduce((sum, c) => sum + c.weight, 0);
  const unspecified = colors.filter(c => c.weight === 0).length;
  const share = unspecified ? Math.max(0, 1 - total) / unspecified : 0;
  const inset = a.shape === "doublecircle" ? 4 : 0;
  const rx = Math.max(1, width / 2 - inset), ry = Math.max(1, height / 2 - inset);
  const point = (fraction: number) => {
    // Weights describe polar angles, not the ellipse's parametric angle.
    const angle = fraction * Math.PI * 2;
    const t = Math.atan2(rx * Math.sin(angle), ry * Math.cos(angle));
    return `${f(x + rx * Math.cos(t))},${f(y - ry * Math.sin(t))}`;
  };
  let start = 0;
  return colors.map((c, i) => {
    const end = i === colors.length - 1 ? 1 : Math.min(1, start + (c.weight || share));
    if (end <= start) return "";
    // Two arcs also represent a full-circle wedge without coincident endpoints.
    const middle = (start + end) / 2;
    const d = `M${f(x)},${f(y)}L${point(start)}A${f(rx)},${f(ry)} 0 0 0 ${point(middle)}A${f(rx)},${f(ry)} 0 0 0 ${point(end)}Z`;
    start = end;
    return `<path fill="${escape(graphvizColor(c.color, a.colorscheme))}" stroke="${escape(a.color ?? "black")}" stroke-width="0.5" d="${d}"/>`;
  }).join("");
}

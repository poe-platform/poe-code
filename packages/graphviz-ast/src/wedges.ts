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
  const rx = width / 2, ry = height / 2;
  const angle = (fraction: number) => {
    // Weights describe polar angles, not the ellipse's parametric angle.
    if (fraction >= 1) return Math.PI * 2;
    const polar = fraction * Math.PI * 2;
    const t = Math.atan2(rx * Math.sin(polar), ry * Math.cos(polar));
    return t < 0 ? t + Math.PI * 2 : t;
  };
  let start = 0;
  return colors.map((c, i) => {
    const end = i === colors.length - 1 ? 1 : Math.min(1, start + (c.weight || share));
    if (end <= start) return "";
    const from = angle(start), to = angle(end);
    let d = `M${f(x)},${f(y)}L${f(x + rx * Math.cos(from))},${f(y - ry * Math.sin(from))}`;
    // Keep the renderer's M/L/C/Z contract for structured and vector exports.
    const count = Math.ceil((to - from) / (Math.PI / 2));
    for (let j = 0; j < count; j++) {
      const t0 = from + (to - from) * j / count;
      const t1 = from + (to - from) * (j + 1) / count;
      const k = 4 / 3 * Math.tan((t1 - t0) / 4);
      d += `C${f(x + rx * (Math.cos(t0) - k * Math.sin(t0)))},${f(y - ry * (Math.sin(t0) + k * Math.cos(t0)))} ${f(x + rx * (Math.cos(t1) + k * Math.sin(t1)))},${f(y - ry * (Math.sin(t1) - k * Math.cos(t1)))} ${f(x + rx * Math.cos(t1))},${f(y - ry * Math.sin(t1))}`;
    }
    d += "Z";
    start = end;
    return `<path fill="${escape(graphvizColor(c.color, a.colorscheme))}" stroke="${escape(graphvizColor(a.color ?? "black", a.colorscheme))}" stroke-width="0.5" d="${d}"/>`;
  }).join("");
}

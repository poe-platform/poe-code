import { graphvizColor } from "./colors.js";
import type { LayoutNode } from "./layout.js";
import { numeric } from "./metrics.js";
import { formatNumber as f } from "./numbers.js";
import { escapeXml } from "./xml.js";

export function radialGradient(node: LayoutNode, id: string): string | undefined {
  const a = node.attributes;
  if (!a.style?.split(",").some(style => style.trim() === "radial")) return;
  if (["none", "plaintext", "plain"].includes(a.shape ?? "") || !a.fillcolor?.includes(":")) return "";
  // Graphviz radial fills use two unweighted stops, even for weighted color lists.
  const stops = a.fillcolor.split(":", 2).map((entry, offset) => {
    let color = graphvizColor(entry.split(";", 1)[0]!.trim() || "black", a.colorscheme);
    let opacity = 1;
    if (color === "transparent" || color === "none") {
      color = "#000000";
      opacity = 0;
    } else if (color.startsWith("#") && color.length === 9) {
      const alpha = Number.parseInt(color.slice(7), 16);
      if (Number.isFinite(alpha)) {
        opacity = alpha / 255;
        color = color.slice(0, 7);
      }
    }
    return `<stop offset="${offset}" stop-color="${escapeXml(color)}" stop-opacity="${f(opacity)}"/>`;
  }).join("");
  const angle = Math.trunc(numeric(a.gradientangle, 0));
  const radians = angle * Math.PI / 180;
  const x = angle ? Math.round(50 + 50 * Math.cos(radians)) : 50;
  const y = angle ? Math.round(50 - 50 * Math.sin(radians)) : 50;
  return `<defs><radialGradient id="${id}" cx="50%" cy="50%" r="75%" fx="${x}%" fy="${y}%">${stops}</radialGradient></defs>`;
}

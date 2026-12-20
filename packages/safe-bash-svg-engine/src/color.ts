import parse from "css-tree/parser";
import generate from "css-tree/generator";
import { lexer } from "css-tree";

/** Adapt CSS colors to the shared image parser and the artwork renderer. */
export function normalizeColor(value: string): string {
  value = value.trim().toLowerCase();
  if (!["rgb", "rgba", "hsl", "hsla"].includes(value.slice(0, value.indexOf("(")))) return value;
  const parsed = parse(value, { context: "value" });
  const fn = parsed.type === "Value" ? parsed.children.first : undefined;
  if (fn?.type === "Function") {
    // Decode modern RGB once; hex bytes also avoid resvg truncating 50% alpha to 127.
    if (["rgb", "rgba"].includes(fn.name) && !value.includes(",") && lexer.matchType("color", parsed).matched) {
      const channels = fn.children.toArray().filter(node => node.type !== "Operator");
      if ((channels.length === 3 || channels.length === 4) && channels.every(node => node.type === "Number" || node.type === "Percentage")) {
        const components = channels.map((node, index) => {
          const limit = index === 3 ? 1 : 255;
          return Math.max(0, Math.min(limit, Number(node.value) * (node.type === "Percentage" ? limit : 1) / (node.type === "Percentage" ? 100 : 1)));
        });
        return "#" + [...components.slice(0, 3), (components[3] ?? 1) * 255]
          .map(component => Math.round(component).toString(16).padStart(2, "0")).join("");
      }
    }
    const hue = fn.children.first;
    // Both renderers accept unitless degrees, but reject CSS degree dimensions.
    if (["hsl", "hsla"].includes(fn.name) && hue?.type === "Dimension" && hue.unit === "deg") {
      fn.children.shift();
      fn.children.prependData({ type: "Number", value: hue.value });
    }
    const alpha = fn.children.size === 7 ? fn.children.last : undefined;
    if (["rgb", "rgba"].includes(fn.name)) {
      if (!lexer.matchType("color", parsed).matched) throw new SyntaxError("Invalid SVG color");
      fn.children.forEach((channel, item) => {
        if (channel.type === "Percentage" && channel !== alpha) {
          item.data = { type: "Number", value: String(Math.max(0, Math.min(100, Number(channel.value))) * 255 / 100) };
        }
      });
    }
    // SVG uses CSS alpha, while the shared image parser also accepts byte alpha.
    if (alpha?.type === "Number") alpha.value = String(Math.max(0, Math.min(1, Number(alpha.value))));
  }
  return generate(parsed);
}

import { expect, test } from "vitest";
import { graphvizColor } from "./colors.js";
import reference from "./fixtures/x11.json" with { type: "json" };
import { layoutGraph, parseDot, renderSvg } from "./index.js";

// Recorded default X11 table: https://graphviz.org/doc/info/colors.html#x11
// The reference uses fffffe as a placeholder for the transparent entries.
test.each(Object.entries(reference))("resolves X11 color %s", (name, rgb) => {
  const expected = name === "none" || name === "transparent" ? name : `#${rgb}`;
  expect(graphvizColor(name)).toBe(expected);
  expect(graphvizColor(name.toUpperCase())).toBe(expected);
});

test.each(["#ffd700", "#AbCDef80", "#123", "unknown", "constructor", "__proto__", "x".repeat(100_000)])(
  "preserves literal and unrecognized colors %#", value => {
    expect(graphvizColor(value)).toBe(value);
  }
);

test.each(["gold", "gray50", "green", "purple", "transparent", "#AbCDef80"])(
  "resolves the graph background %s without changing the layout", name => {
    const layout = layoutGraph(parseDot(`digraph { bgcolor="${name}"; a }`));
    const svg = renderSvg(layout);
    expect(svg).toContain(`fill="${graphvizColor(name)}"`);
    expect(layout.attributes.bgcolor).toBe(name);
    expect(() => renderSvg(layout, new TextEncoder().encode(svg).length - 1)).toThrow("output byte limit");
  }
);

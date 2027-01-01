import { expect, test, vi } from "vitest";
import { layoutGraph } from "./layout.js";
import { parseDot } from "./dot.js";
import { renderSvg } from "./svg.js";

test("SVG styles receive intact escaped output and leave the layout reusable", () => {
  const layout = layoutGraph(parseDot('digraph { a [label="<a> & café",color="#aabbcc",URL="/a?x=1&y=2"]; a -> b }'));
  const before = structuredClone(layout);
  const original = renderSvg(layout);
  const styleSvg = vi.fn((svg: string) => svg + "<!-- styled -->");
  const drawingStyle = Object.freeze({ styleSvg });
  expect(renderSvg(layout, undefined, undefined, { drawingStyle })).toBe(original + "<!-- styled -->");
  expect(styleSvg).toHaveBeenCalledExactlyOnceWith(original);
  expect(original).toContain("&lt;a&gt; &amp; café");
  expect(original).toContain('stroke="#aabbcc"');
  expect(layout).toEqual(before);
  expect(renderSvg(layout)).toBe(original);
});

test("styled SVG enforces exact UTF-8 output limits", () => {
  const layout = layoutGraph(parseDot("digraph { a -> b }"));
  const drawingStyle = { styleSvg: (svg: string) => svg + "<!-- é🦋 -->" };
  const expected = drawingStyle.styleSvg(renderSvg(layout));
  const bytes = new TextEncoder().encode(expected).length;
  expect(renderSvg(layout, bytes, undefined, { drawingStyle })).toBe(expected);
  expect(() => renderSvg(layout, bytes - 1, undefined, { drawingStyle }))
    .toThrow("output byte limit exceeded");
});

test("owner budget is checked after the injected style returns", () => {
  const layout = layoutGraph(parseDot("digraph { a }"));
  const reason = new Error("owner stopped styling");
  let styled = false;
  expect(() => renderSvg(layout, undefined, () => { if (styled) throw reason; }, {
    drawingStyle: { styleSvg(svg) { styled = true; return svg; } }
  })).toThrow(reason);
});

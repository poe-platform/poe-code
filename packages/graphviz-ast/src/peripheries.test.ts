import { expect, test } from "vitest";
import { layoutGraph, parseDot, renderSvg } from "./index.js";
import { parseXml, type Element } from "./xml.js";

function elements(element: Element): Element[] {
  return [element, ...element.children.flatMap(child => typeof child === "string" ? [] : elements(child))];
}

// Recorded Graphviz 16.1.3 SVG semantics; no reference executable in tests.
test.each(["ellipse", "oval", "circle", "doublecircle", "box", "diamond"])("honors %s peripheries and retains fill and labels", shape => {
  for (const count of [0, 1, 2, 3]) for (const filled of [false, true]) {
    const source = `digraph { node [peripheries=${count}]; a [shape=${shape},label="Label",fixedsize=true,width=1,height=.5,color=purple,penwidth=2,style="dashed${filled ? ",filled" : ""}",fillcolor=red] }`;
    const all = elements(parseXml(renderSvg(layoutGraph(parseDot(source)))));
    const shapes = all.filter(e => ["ellipse", "rect", "polygon"].includes(e.name));
    const outlines = shapes.filter(e => e.attributes.stroke && e.attributes.stroke !== "none");
    expect(outlines, `${shape} ${count} filled=${filled}`).toHaveLength(count);
    expect(shapes.filter(e => e.attributes.fill === "#ff0000")).toHaveLength(filled ? 1 : 0);
    expect(all.some(e => e.name === "text" && e.children.includes("Label"))).toBe(true);
    expect(outlines.every(e => e.attributes.stroke === "#a020f0" && e.attributes["stroke-width"] === "2" && e.attributes["stroke-dasharray"] === "5,3")).toBe(true);
    if (shape === "ellipse" && count > 0) {
      expect(outlines.map(e => Number(e.attributes.rx))).toEqual(Array.from({ length: count }, (_, i) => 36 + i * 4));
      expect(outlines.map(e => Number(e.attributes.ry))).toEqual(Array.from({ length: count }, (_, i) => 18 + i * 4));
    }
  }
});

test("preserves shape defaults and explicit overrides", () => {
  for (const [shape, count] of [["ellipse", 1], ["doublecircle", 2], ["doubleoctagon", 2], ["tripleoctagon", 3]] as const) {
    for (const explicit of [false, true]) {
      const svg = renderSvg(layoutGraph(parseDot(`graph { a [shape=${shape},label="",${explicit ? "peripheries=1" : ""}] }`)));
      expect(elements(parseXml(svg)).filter(e => ["ellipse", "polygon"].includes(e.name))).toHaveLength(explicit ? 1 : count);
    }
  }
});

test("rejects excessive outlines before rendering", () => {
  expect(() => renderSvg(layoutGraph(parseDot("graph { a [peripheries=1000000000] }")))).toThrow("256 peripheries");
});

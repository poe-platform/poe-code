import { expect, test } from "vitest";
import { layoutGraph, parseDot, renderSvg } from "./index.js";
import { parseXml, type Element } from "./xml.js";

function elements(element: Element): Element[] {
  return [element, ...element.children.flatMap(child => typeof child === "string" ? [] : elements(child))];
}

// Recorded Graphviz 16.1.3 behavior: bold sets a 2pt outline, unless penwidth is set.
test.each(["box", "ellipse"])("renders bold %s outlines without changing label weight", shape => {
  for (const [attributes, width] of [
    ["", "1"],
    ["style=bold", "2"],
    ['style="filled, bold, dashed"', "2"],
    ["style=bold,penwidth=0", "0"],
    ["style=bold,penwidth=0.5", "0.5"],
    ["style=bold,penwidth=3", "3"]
  ]) {
    const source = `digraph { node [${attributes}]; a [shape=${shape},label="Label",fixedsize=true,width=1,height=.5,fillcolor=red] }`;
    const svg = elements(parseXml(renderSvg(layoutGraph(parseDot(source)))));
    const node = svg.find(e => e.attributes.class === "node")!;
    const outline = elements(node).find(e => ["rect", "polygon", "ellipse"].includes(e.name))!;
    expect(outline.attributes["stroke-width"] ?? "1", attributes).toBe(width);
    expect(outline.attributes.fill).toBe(attributes.includes("filled") ? "#ff0000" : "none");
    if (attributes.includes("dashed")) expect(outline.attributes["stroke-dasharray"]).toBe("5,3");
    const label = elements(node).find(e => e.name === "text")!;
    expect(label.children).toEqual(["Label"]);
    expect(label.attributes["font-weight"] ?? "normal").toBe("normal");
  }
});

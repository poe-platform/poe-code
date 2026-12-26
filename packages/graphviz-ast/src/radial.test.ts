import { expect, test } from "vitest";
import { parseDot } from "./dot.js";
import { layoutGraph } from "./layout.js";
import { renderSvg } from "./svg.js";

const svg = (attributes: string) => renderSvg(layoutGraph(parseDot(
  `digraph { a [label="",style=radial,${attributes}] }`
)));

// Recorded SVG semantics from Graphviz 16.1.3 (@viz-js/viz 3.32.0).
// Radial gradients ignore color weights and use the first two colors.
test.each(["red:blue", "red;0.3:blue", "red:blue;0.3", "red:blue:green"])(
  "paints a radial node with %s", fillcolor => {
    const output = svg(`fillcolor="${fillcolor}"`);
    expect(output).toContain('<radialGradient id="node-gradient-0" cx="50%" cy="50%" r="75%" fx="50%" fy="50%">');
    expect(output).toContain('<stop offset="0" stop-color="#ff0000" stop-opacity="1"/>');
    expect(output).toContain('<stop offset="1" stop-color="#0000ff" stop-opacity="1"/>');
    expect(output).toContain('<ellipse fill="url(#node-gradient-0)" stroke="#000000"');
    expect(output).not.toContain(`fill="${fillcolor}"`);
  }
);

test.each([[0, 50, 50], [45, 85, 15], [90, 50, 0], [180, 0, 50], [270, 50, 100], [360, 100, 50], [-90, 50, 50]])(
  "positions the focus at angle %s", (angle, x, y) => {
    expect(svg(`fillcolor="red:blue",gradientangle=${angle}`)).toContain(`fx="${x}%" fy="${y}%"`);
  }
);

test("preserves stop transparency and resolves each color in its scheme", () => {
  const output = svg('fillcolor="#ff000080:transparent"');
  expect(output).toContain('stop-color="#ff0000" stop-opacity="0.502"');
  expect(output).toContain('stop-color="#000000" stop-opacity="0"');
  const palette = svg('colorscheme=accent3,fillcolor="1:2"');
  expect(palette).toContain('stop-color="#7fc97f"');
  expect(palette).toContain('stop-color="#beaed4"');
});

test("supports solid radial fills and default colors", () => {
  expect(svg('fillcolor=red')).toContain('<ellipse fill="#ff0000"');
  expect(svg('')).toContain('<ellipse fill="#d3d3d3"');
  expect(svg('fillcolor="red:"')).toContain('<stop offset="1" stop-color="#000000"');
});

test("keeps node gradients independent, respects hidden nodes and bounds output", () => {
  const layout = layoutGraph(parseDot('digraph { node [style="radial,dashed",label=""]; a [fillcolor="red:blue"]; b [shape=box,fillcolor="blue:red"]; c [style="radial,invis"]; d [shape=none] }'));
  const output = renderSvg(layout);
  expect(output.match(/<radialGradient /g)).toHaveLength(2);
  expect(output).toContain('<rect fill="url(#node-gradient-1)" stroke="#000000" stroke-dasharray="5,3"');
  expect(layout.nodes[0]!.attributes.fillcolor).toBe('red:blue');
  expect(() => renderSvg(layout, new TextEncoder().encode(output).length - 1)).toThrow('output byte limit');
});

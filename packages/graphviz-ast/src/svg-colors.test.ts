import { expect, test } from "vitest";
import { layoutGraph, parseDot, renderSvg } from "./index.js";

test.each([
  'a[shape=record,label="one|two",color="PAINT",fontcolor="PAINT"]',
  'a[shape=box,style=striped,fillcolor="PAINT:blue",color="PAINT"]',
  'a[style=wedged,fillcolor="PAINT:blue",color="PAINT"]',
  'subgraph cluster_a { style=filled; fillcolor="PAINT"; color="PAINT"; fontcolor="PAINT"; label="cluster"; a }',
  'a[fontcolor="PAINT",label=<<B>bold</B>>]',
  'a[label=<<TABLE COLOR="PAINT" BGCOLOR="PAINT"><TR><TD COLOR="PAINT" BGCOLOR="PAINT"><FONT COLOR="PAINT">text</FONT></TD></TR></TABLE>>]',
  'a -> b[color="PAINT",fontcolor="PAINT",labelfontcolor="PAINT",label="edge",headlabel="head",taillabel="tail",decorate=true,dir=both]'
])("resolves X11 colors throughout SVG drawing: %s", body => {
  const layout = layoutGraph(parseDot(`digraph { ${body.replaceAll("PAINT", "lightblue")} }`));
  const original = layoutGraph(parseDot(`digraph { ${body.replaceAll("PAINT", "lightblue")} }`));
  const expected = layoutGraph(parseDot(`digraph { ${body.replaceAll("PAINT", "#add8e6")} }`));
  expect(renderSvg(layout)).toBe(renderSvg(expected));
  expect(layout).toEqual(original);
});

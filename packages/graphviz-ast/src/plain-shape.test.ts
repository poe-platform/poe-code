import { expect, test } from "vitest";
import { layoutGraph, parseDot, renderSvg, serializeDot } from "./index.js";

const labels = ['"Hello"', '<<B>Hello</B>>', '<<TABLE><TR><TD PORT="p">Hello</TD></TR><TR><TD>world</TD></TR></TABLE>>'];

test.each(labels)("plain sizes %s entirely from the label and retains input attributes", label => {
  const control = layoutGraph(parseDot(`digraph { a [shape=none,width=0,height=0,margin=0,label=${label}] }`));
  for (const dimensions of ["", ',width=8,height=6,margin="2,3"']) {
    const ast = parseDot(`digraph { a [shape=plain,label=${label}${dimensions}] }`);
    const before = serializeDot(ast);
    const actual = layoutGraph(ast);
    expect(actual.nodes[0]).toMatchObject({
      width: control.nodes[0]!.width, height: control.nodes[0]!.height,
      attributes: { shape: "plain", label: control.nodes[0]!.attributes.label }
    });
    expect(renderSvg(actual)).toBe(renderSvg(control));
    expect(serializeDot(ast)).toBe(before);
    if (dimensions) expect(actual.nodes[0]!.attributes).toMatchObject({ width: "8", height: "6", margin: "2,3" });
  }
});

test.each(["filled", "radial", "diagonals"])("plain omits outlines and %s decorations", style => {
  const attributes = `label="Hello",style=${style},fillcolor="red:blue",peripheries=3`;
  const plain = layoutGraph(parseDot(`digraph { a [shape=plain,${attributes}] }`));
  const none = layoutGraph(parseDot(`digraph { a [shape=none,width=0,height=0,margin=0,${attributes}] }`));
  expect(renderSvg(plain)).toBe(renderSvg(none));
});

test("plain HTML ports retain their coordinates and edge attachments", () => {
  const source = `digraph { a [shape=plain,label=${labels[2]}]; a:p -> b }`;
  const plain = layoutGraph(parseDot(source));
  const none = layoutGraph(parseDot(source.replace("shape=plain", "shape=none,width=0,height=0,margin=0")));
  expect(plain.nodes[0]!.ports).toEqual(none.nodes[0]!.ports);
  expect(plain.edges).toEqual(none.edges);
  expect(renderSvg(plain)).toBe(renderSvg(none));
});

test.each(["none", "plaintext"])("%s continues to honor explicit dimensions and margins", shape => {
  const graph = layoutGraph(parseDot(`digraph { a [shape=${shape},label="Hello",width=8,height=6,margin="2,3"] }`));
  expect(graph.nodes[0]).toMatchObject({ width: 576, height: 448.8 });
  expect(renderSvg(graph).split('<g class="node">')[1]).not.toMatch(/<(?:ellipse|rect|polygon)\b/);
});

test("plain labels still enforce the SVG output limit", () => {
  const graph = layoutGraph(parseDot('digraph { a [shape=plain,label=<<B>Hello</B>>] }'));
  const svg = renderSvg(graph);
  const bytes = new TextEncoder().encode(svg).length;
  expect(renderSvg(graph, bytes)).toBe(svg);
  expect(() => renderSvg(graph, bytes - 1)).toThrow("output byte limit exceeded");
});

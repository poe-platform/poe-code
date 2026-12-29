import { expect, test } from "vitest";
import { layoutGraph, parseDot, renderSvg } from "./index.js";

for (const shape of ["record", "Mrecord"]) {
  for (const fontsize of [12, 18]) {
    test.each([1, 2, 4, 8])(`${shape} fits %i stacked rows at ${fontsize} points`, (rows) => {
      const label = Array.from({ length: rows }, (_, i) => `<p${i}>Row${i}`).join("|");
      const graph = layoutGraph(parseDot(`digraph { a [shape=${shape},fontsize=${fontsize},label="{${label}}"] }`));
      const node = graph.nodes[0]!;
      expect(node.height).toBeGreaterThanOrEqual(rows * fontsize * 1.2);
      for (const port of Object.values(node.ports)) {
        expect(port.height).toBeGreaterThanOrEqual(fontsize * 1.2 + 0.11 * 144 - 1e-9);
      }
      const svg = renderSvg(graph);
      const baselines = [...svg.matchAll(/<text[^>]* y="([^"]+)"[^>]*>Row\d<\/text>/g)].map(match => Number(match[1]));
      expect(baselines).toHaveLength(rows);
      for (let i = 1; i < rows; i++) expect(baselines[i]! - baselines[i - 1]!).toBeGreaterThanOrEqual(fontsize);
      expect(svg.includes('rx="8"')).toBe(shape === "Mrecord");
    });
  }

  test(`${shape} fits unequal labels in horizontal cells without stacking them`, () => {
    const graph = layoutGraph(parseDot(`digraph { a [shape=${shape},fontsize=20,fontname=Courier,margin="0.2,0.1",label="<short>i|<long>MMMMMM|<last>x"] }`));
    const node = graph.nodes[0]!;
    expect(node.height).toBeCloseTo(24 + 14.4);
    expect(node.ports.long!.width).toBeGreaterThanOrEqual(72 + 28.8 - 1e-9);
    expect(node.ports.short!.y).toBe(node.ports.long!.y);
    expect(node.ports.last!.x).toBeGreaterThan(node.ports.long!.x);
  });

  test(`${shape} fits mixed nested cells and keeps edge endpoints on their ports`, () => {
    const graph = layoutGraph(parseDot(`digraph {
      a [shape=${shape},fontsize=20,fontname=Courier,margin="0.2,0.1",label="{<title>Title|{<short>i|{<a>MMMMMMMM|<b>b|<c>c|<d>d}}}"];
      a:a:e -> b;
    }`));
    const node = graph.nodes[0]!;
    for (const [name, port] of Object.entries(node.ports)) {
      const letters = name === "a" ? 8 : name === "title" ? 5 : 1;
      expect(port.width).toBeGreaterThanOrEqual(letters * 12 + 28.8 - 1e-9);
      expect(port.height).toBeGreaterThanOrEqual(24 + 14.4 - 1e-9);
    }
    const port = node.ports.a!;
    expect(graph.edges[0]!.points[0]!.x).toBeCloseTo(port.x + port.width / 2);
    expect(graph.edges[0]!.points[0]!.y).toBeCloseTo(port.y);
    const text = renderSvg(graph).match(/<text[^>]* x="([^"]+)" y="([^"]+)"[^>]*>MMMMMMMM<\/text>/)!;
    expect(Number(text[1])).toBeCloseTo(port.x, 3);
    expect(Number(text[2])).toBeCloseTo(port.y + 7, 3);
  });

  test(`${shape} measures multiline cells and preserves explicit fixed dimensions`, () => {
    const source = `digraph { a [shape=${shape},fontsize=20,fontname=Courier,label="{<p>first
second|<q>last}"] }`;
    const node = layoutGraph(parseDot(source)).nodes[0]!;
    expect(node.ports.p!.height).toBeGreaterThanOrEqual(48 + 0.11 * 144 - 1e-9);
    const fixed = layoutGraph(parseDot(source.replace("fontsize=20", 'fixedsize=true,width=1,height=0.5,fontsize=20'))).nodes[0]!;
    expect([fixed.width, fixed.height]).toEqual([72, 36]);
  });
}

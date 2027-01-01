import { expect, test } from "vitest";
import { layoutGraph, parseDot, renderSvg } from "./index.js";

for (const shape of ["record", "Mrecord"]) {
  for (const rankdir of ["TB", "BT", "LR", "RL"]) {
    test.each([0, 1, 2])(`${shape} in ${rankdir} alternates orientation at depth %i`, depth => {
      const label = "{".repeat(depth) + "<pa>A|<pb>B|<pc>C" + "}".repeat(depth);
      const layout = layoutGraph(parseDot(`digraph {
        rankdir=${rankdir}; n [shape=${shape},label="${label}",width=4,height=3,fixedsize=true];
        n:pa -> a; n:pb -> b; n:pc -> c;
      }`));
      const node = layout.nodes[0]!;
      const horizontal = ["TB", "BT"].includes(rankdir) === (depth % 2 === 0);
      expect(layout.attributes.rankdir).toBe(rankdir);
      expect(Object.keys(node.ports)).toEqual(["pa", "pb", "pc"]);
      expect([node.width, node.height]).toEqual([288, 216]);
      const svg = renderSvg(layout).match(/<g class="node"><title>n<\/title>(.*?)<\/g>/s)![1]!;
      const texts = [...svg.matchAll(/<text[^>]* x="([^"]+)" y="([^"]+)"[^>]*>([ABC])<\/text>/g)];
      expect(texts.map(match => match[3])).toEqual(["A", "B", "C"]);
      for (const [i, name] of ["pa", "pb", "pc"].entries()) {
        const port = node.ports[name]!;
        expect(port.width).toBeCloseTo(horizontal ? 96 : 288);
        expect(port.height).toBeCloseTo(horizontal ? 216 : 72);
        expect(port.x).toBeCloseTo(node.x + (horizontal ? (i - 1) * 96 : 0));
        expect(port.y).toBeCloseTo(node.y + (horizontal ? 0 : (i - 1) * 72));
        expect(Number(texts[i]![1])).toBeCloseTo(port.x, 1);
        // SVG text uses a baseline below the field center.
        expect(Number(texts[i]![2]) - port.y).toBeCloseTo(4.9, 1);
        const tip = layout.edges[i]!.points[0]!;
        expect(Math.max(
          Math.abs(tip.x - port.x) / port.width,
          Math.abs(tip.y - port.y) / port.height
        )).toBeCloseTo(0.5);
        expect(Math.max(
          Math.abs(tip.x - node.x) / node.width,
          Math.abs(tip.y - node.y) / node.height
        )).toBeCloseTo(0.5);
      }
      const dividers = [...svg.matchAll(/<path[^>]* d="M([^,]+),([^L]+)L([^,]+),([^"]+)"/g)];
      expect(dividers).toHaveLength(2);
      for (const [i, divider] of dividers.entries()) {
        const [x1, y1, x2, y2] = divider.slice(1).map(Number);
        if (horizontal) {
          expect(x1).toBeCloseTo(node.x - 144 + (i + 1) * 96, 1);
          expect(x2).toBe(x1);
          expect(y2! - y1!).toBeCloseTo(node.height, 1);
        } else {
          expect(y1).toBeCloseTo(node.y - 108 + (i + 1) * 72, 1);
          expect(y2).toBe(y1);
          expect(x2! - x1!).toBeCloseTo(node.width, 1);
        }
      }
    });

    test.each([0, 1])(`${shape} in ${rankdir} measures cells at depth %i`, depth => {
      const label = "{".repeat(depth) + "<a>WWWW|<b>WWWW|<c>WWWW" + "}".repeat(depth);
      const node = layoutGraph(parseDot(`digraph { rankdir=${rankdir};
        n [shape=${shape},label="${label}",width=0,height=0,margin=0];
      }`)).nodes[0]!;
      for (const port of Object.values(node.ports)) {
        expect(port.width).toBeGreaterThanOrEqual(4 * 14 * 0.944 - 0.001);
        expect(port.height).toBeGreaterThanOrEqual(14 * 1.2 - 0.001);
      }
      const horizontal = ["TB", "BT"].includes(rankdir) === (depth === 0);
      expect(node.width).toBeCloseTo(4 * 14 * 0.944 * (horizontal ? 3 : 1));
      expect(node.height).toBeCloseTo(14 * 1.2 * (horizontal ? 1 : 3));
    });
  }
}

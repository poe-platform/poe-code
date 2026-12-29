import { expect, test } from "vitest";
import { renderGraph, settings } from "./index.js";

// Graphviz record fields alternate at each brace; LR/RL start vertically.
for (const shape of ["record", "Mrecord"]) {
  for (const rankdir of ["TB", "BT", "LR", "RL"]) {
    test.each(["A|B|C", "{A|B|C}"])(`${shape} preserves ${rankdir} field orientation for %s`, async label => {
      const source = `digraph { rankdir=${rankdir}; a [shape=${shape},label="${label}"] }`;
      const svg = new TextDecoder().decode(await renderGraph(source, "svg", "dot", {}, settings({})));
      const texts = [...svg.matchAll(/<text[^>]* x="([^"]+)" y="([^"]+)"[^>]*>([ABC])<\/text>/g)];
      expect(texts.map(match => match[3])).toEqual(["A", "B", "C"]);
      const vertical = ["LR", "RL"].includes(rankdir) !== label.startsWith("{");
      expect(new Set(texts.map(match => match[1])).size).toBe(vertical ? 1 : 3);
      expect(new Set(texts.map(match => match[2])).size).toBe(vertical ? 3 : 1);
    });
  }
}

import { expect, test } from "vitest";
import { labelSize, layoutGraph, parseDot, renderSvg } from "./index.js";

test.each(["TB", "BT", "LR", "RL"])("reserves nested title space in %s layouts", rankdir => {
  for (const label of ['"Outer"', '"Outer\\nDepartment\\nReports"', '<<B>Outer</B><BR/>Department>']) {
    const source = `digraph { rankdir=${rankdir};
      subgraph cluster_outer { label=${label}; fontsize=24;
        subgraph cluster_inner { label="Inner\\nStage two"; fontsize=18; a -> b; }
        x;
      }
      subgraph cluster_sibling { label="Sibling"; c -> d; }
      y;
    }`;
    const layout = layoutGraph(parseDot(source));
    const svg = renderSvg(layout);
    for (const cluster of layout.clusters) {
      const title = labelSize(cluster.attributes);
      // The complete header fits above every member and child frame.
      for (const node of layout.nodes.filter(node => cluster.nodes.includes(node.id)))
        expect(node.y - node.height / 2).toBeGreaterThan(cluster.y + title.height);
      for (const child of layout.clusters.filter(child => child.parent === cluster.id)) {
        expect(child.y).toBeGreaterThan(cluster.y + title.height);
        expect(child.x).toBeGreaterThanOrEqual(cluster.x);
        expect(child.x + child.width).toBeLessThanOrEqual(cluster.x + cluster.width);
        expect(child.y + child.height).toBeLessThanOrEqual(cluster.y + cluster.height);
      }
      const group = svg.match(new RegExp(`<g class="cluster"><title>${cluster.id}</title>(.*?)</g>`))![1]!;
      for (const match of group.matchAll(/<text[^>]* y="([^"]+)"[^>]* font-size="([^"]+)"/g)) {
        const baseline = Number(match[1]), fontSize = Number(match[2]);
        expect(baseline - fontSize).toBeGreaterThanOrEqual(cluster.y - 0.01);
        expect(baseline + fontSize * 0.2).toBeLessThan(cluster.y + title.height + 12);
      }
    }
    expect(layoutGraph(parseDot(source))).toEqual(layout);
  }
});

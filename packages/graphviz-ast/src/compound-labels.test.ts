import { expect, test } from "vitest";
import { labelSize, layoutGraph, parseDot } from "./index.js";

test.each(["TB", "BT", "LR", "RL"])("keeps compound labels clear of nested cluster frames in %s", (rankdir) => {
  const graph = layoutGraph(parseDot(`digraph {
    rankdir=${rankdir}; compound=true;
    subgraph cluster_outer {
      label="Outer";
      subgraph cluster_inner { label="Inner"; a->b; }
      subgraph cluster_other { label="Other"; c->d; }
      b->c[ltail=cluster_inner,lhead=cluster_other,label="handoff"];
    }
    d->e;
  }`));
  const edge = graph.edges.find(edge => edge.attributes.label === "handoff")!;
  const size = labelSize(edge.attributes);
  const left = edge.label.x - size.width / 2, right = edge.label.x + size.width / 2;
  const top = edge.label.y - size.height / 2, bottom = edge.label.y + size.height / 2;
  for (const cluster of graph.clusters) {
    for (const y of [cluster.y, cluster.y + cluster.height])
      expect(top < y && bottom > y && left < cluster.x + cluster.width && right > cluster.x).toBe(false);
    for (const x of [cluster.x, cluster.x + cluster.width])
      expect(left < x && right > x && top < cluster.y + cluster.height && bottom > cluster.y).toBe(false);
  }
  expect(left).toBeGreaterThanOrEqual(0);
  expect(top).toBeGreaterThanOrEqual(0);
  expect(right).toBeLessThanOrEqual(graph.width);
  expect(bottom).toBeLessThanOrEqual(graph.height);
});

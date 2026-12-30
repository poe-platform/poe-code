import { expect, test } from "vitest";
import { layoutGraph, parseDot, type GraphLayout } from "./index.js";

function checkClusters(layout: GraphLayout) {
  for (const cluster of layout.clusters) {
    for (const node of layout.nodes) {
      const left = node.x - node.width / 2, right = node.x + node.width / 2;
      const top = node.y - node.height / 2, bottom = node.y + node.height / 2;
      if (cluster.nodes.includes(node.id)) {
        expect(left).toBeGreaterThanOrEqual(cluster.x - 1e-6);
        expect(right).toBeLessThanOrEqual(cluster.x + cluster.width + 1e-6);
        expect(top).toBeGreaterThanOrEqual(cluster.y - 1e-6);
        expect(bottom).toBeLessThanOrEqual(cluster.y + cluster.height + 1e-6);
      } else {
        expect(right <= cluster.x || left >= cluster.x + cluster.width ||
          bottom <= cluster.y || top >= cluster.y + cluster.height,
        `${node.id} intersects ${cluster.id}`).toBe(true);
      }
    }
  }
}

test.each(["LR", "RL", "TB", "BT"])("keeps nonmembers outside cluster frames in %s layouts", rankdir => {
  for (const label of ['""', '"Jobs"', '"Jobs\\nQueue"', '<<B>Jobs</B><BR/>Queue>']) {
    for (const outsider of ["", "x;"]) {
      const source = `digraph { rankdir=${rankdir}; subgraph cluster_c { label=${label}; a -> b; } ${outsider} }`;
      const layout = layoutGraph(parseDot(source));
      expect(layout.clusters[0]!.nodes).toEqual(["a", "b"]);
      expect(layout.edges.map(edge => [edge.tail.id, edge.head.id])).toEqual([["a", "b"]]);
      checkClusters(layout);
      expect(layoutGraph(parseDot(source))).toEqual(layout);
    }
  }
});

test.each(["LR", "RL", "TB", "BT"])("separates nested and sibling cluster frames in %s layouts", rankdir => {
  const layout = layoutGraph(parseDot(`digraph {
    rankdir=${rankdir}; nodesep=0.05;
    subgraph cluster_outer { label="Outer"; margin=20;
      subgraph cluster_inner { label="Inner"; a -> b; }
      x;
    }
    subgraph cluster_other { label="Other"; c -> d; }
    y; z; a -> d;
  }`));
  checkClusters(layout);
  const outer = layout.clusters.find(cluster => cluster.id === "cluster_outer")!;
  const inner = layout.clusters.find(cluster => cluster.id === "cluster_inner")!;
  expect(inner.x).toBeGreaterThanOrEqual(outer.x);
  expect(inner.y).toBeGreaterThanOrEqual(outer.y);
  expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width);
  expect(inner.y + inner.height).toBeLessThanOrEqual(outer.y + outer.height);
});

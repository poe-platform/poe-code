import { expect, test } from "vitest";
import { parseDot } from "./dot.js";
import { resolveGraph } from "./model.js";
import cases from "./fixtures/inherited-defaults.json" with { type: "json" };

// Recorded Graphviz 2.43.0 and 16.1.3 agree on these attributes and identities.
test.each(cases)("resolves reopened defaults: $name", ({ source, expected }) => {
  const model = resolveGraph(parseDot(source));
  const attrs = (attributes: { color?: string; tag?: string }) => ({
    color: attributes.color ?? "", tag: attributes.tag ?? ""
  });
  expect(model.nodes.map(({ id, attributes }) => ({ name: id, ...attrs(attributes) }))).toEqual(
    expected.objects.slice(expected._subgraph_cnt).map(node => ({
      name: node.name, ...attrs(node)
    }))
  );
  expect(model.edges.map(({ tail, head, attributes }) => ({
    tail: tail.id, head: head.id, ...attrs(attributes)
  }))).toEqual(expected.edges.map(edge => ({
    tail: expected.objects[edge.tail]!.name,
    head: expected.objects[edge.head]!.name,
    ...attrs(edge)
  })));
});

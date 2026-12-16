import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseMermaid, renderMermaidSvg } from './index.js';

// https://mermaid.js.org/syntax/mindmap.html#icons-and-classes
test('mindmap annotations attach to the preceding node without changing its hierarchy', () => {
  const source = 'mindmap\n root((Project))\n  ::icon(fa fa-book)\n  :::important large\n  Planning\n   :::urgent\n   Research\n  Delivery';
  const document = parseMermaid(source);
  assert.deepEqual(document.nodes.map(node => node.label), ['Project', 'Planning', 'Research', 'Delivery']);
  assert.deepEqual(document.nodes[0]!.classes, ['important', 'large']);
  assert.deepEqual(document.nodes[1]!.classes, ['urgent']);
  assert.deepEqual(document.edges.map(edge => [edge.from, edge.to]), [['root', 'mindmap_1'], ['mindmap_1', 'mindmap_2'], ['root', 'mindmap_3']]);
  const svg = renderMermaidSvg(source).svg;
  assert.ok(svg.includes('class="mmdc-node important large"'));
  assert.ok(svg.includes('data-icon="fa fa-book"'));
});

test('mindmap rejects orphan, malformed, and unsafe annotations', () => {
  for (const source of ['mindmap\n :::orphan\n root', 'mindmap\n root\n ::icon()', 'mindmap\n root\n ::icon(fa fa-book', 'mindmap\n root\n :::', 'mindmap\n root\n ::icon(<script>)']) assert.throws(() => parseMermaid(source));
});

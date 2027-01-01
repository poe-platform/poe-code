import assert from 'node:assert/strict';
import { test } from 'node:test';
import { layoutMermaid, parseMermaid, renderMermaidSvg } from './index.js';

test('treemap omits labels that cannot fit legibly without changing area ratios', () => {
  const source = 'treemap-beta\n"Small": 1\n"Large": 1000';
  const scene = layoutMermaid(parseMermaid(source));
  const [small, large] = scene.nodes;
  assert.equal(small!.lines.length, 0);
  assert.equal(large!.lines.length, 2);
  assert.ok(Math.abs(small!.width * small!.height / (large!.width * large!.height) - 1 / 1000) < 1e-10);
  assert.ok(scene.nodes.flatMap(node => node.lines).every(line => line.fontSize >= 8));
  assert.doesNotThrow(() => renderMermaidSvg(source));
});

test('treemap keeps labels and values when both fit at a readable size', () => {
  const source = 'treemap-beta\n"Portfolio"\n  "One": 20\n  "Two": 30';
  const scene = layoutMermaid(parseMermaid(source));
  assert.deepEqual(scene.nodes.map(node => node.lines.map(line => line.text)), [['Portfolio', '50'], ['One', '20'], ['Two', '30']]);
});

test('treemap retains omitted names and values in accessible SVG metadata', () => {
  const source = 'treemap-beta\n"Small & precise": 1\n"Large": 1000';
  const svg = renderMermaidSvg(source).svg;
  assert.ok(svg.includes('<desc>Small &amp; precise: 1</desc>'));
  assert.ok(!svg.includes('font-size="0"'));
});

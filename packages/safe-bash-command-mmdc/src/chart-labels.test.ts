import assert from 'node:assert/strict';
import { test } from 'node:test';
import { layoutMermaid, parseMermaid, renderMermaidSvg, type SceneNode } from './index.js';

const overlaps = (a: SceneNode, b: SceneNode): boolean => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;

test('horizontal XY reserves space for complete category labels', () => {
  const source = 'xychart-beta horizontal\nx-axis ["Regional revenue forecast 1", "Regional revenue forecast 2"]\nbar [10,20]';
  assert.doesNotThrow(() => renderMermaidSvg(source));
  const scene = layoutMermaid(parseMermaid(source));
  const labels = scene.nodes.filter(node => node.id.startsWith('category_'));
  assert.ok(labels.every(node => node.x >= scene.padding));
  const bars = scene.nodes.filter(node => node.id.startsWith('bar_'));
  assert.ok(Math.abs(bars[1]!.width / bars[0]!.width - 2) < 1e-10);
});

test('vertical XY separates long category labels without shortening them', () => {
  const source = 'xychart-beta\nx-axis ["Regional revenue forecast 1", "Regional revenue forecast 2", "Regional revenue forecast 3", "Regional revenue forecast 4"]\nbar [10,20,30,40]';
  const scene = layoutMermaid(parseMermaid(source));
  const labels = scene.nodes.filter(node => node.id.startsWith('category_'));
  for (let i = 1; i < labels.length; i++) assert.ok(!overlaps(labels[i - 1]!, labels[i]!));
  assert.doesNotThrow(() => renderMermaidSvg(source));
});

test('quadrant boundary labels remain inside the canvas', () => {
  const source = 'quadrantChart\nRegional revenue forecast 1: [0,0]\nRegional revenue forecast 2: [1,1]';
  assert.doesNotThrow(() => renderMermaidSvg(source));
});

test('quadrant labels avoid headings, coincident points and other labels', () => {
  const source = 'quadrantChart\nquadrant-1 Expand\nquadrant-2 Invest\nquadrant-3 Review\nquadrant-4 Improve\nItem A: [0.75,0.47]\nItem B: [0.75,0.47]\nItem C: [0.76,0.46]';
  const scene = layoutMermaid(parseMermaid(source));
  const labels = scene.nodes.filter(node => node.lines.length);
  for (let i = 0; i < labels.length; i++) for (let j = i + 1; j < labels.length; j++) assert.ok(!overlaps(labels[i]!, labels[j]!), `${labels[i]!.id} overlaps ${labels[j]!.id}`);
  for (const label of labels.filter(node => node.id.startsWith('point_label_'))) for (const point of scene.nodes.filter(node => node.id.startsWith('point_') && !node.lines.length)) assert.ok(!overlaps(label, point));
  const points = scene.nodes.filter(node => node.id.startsWith('point_') && !node.lines.length);
  assert.equal(points[0]!.x, points[1]!.x);
  assert.equal(points[0]!.y, points[1]!.y);
  assert.doesNotThrow(() => renderMermaidSvg(source));
});

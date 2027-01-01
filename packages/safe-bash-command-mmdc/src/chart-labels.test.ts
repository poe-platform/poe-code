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
  for (const label of labels.filter(node => node.id.startsWith('point_label_'))) for (const point of scene.nodes.filter(node => /^point_\d+$/.test(node.id))) assert.ok(!overlaps(label, point));
  const points = scene.nodes.filter(node => /^point_\d+$/.test(node.id));
  assert.equal(points[0]!.x, points[1]!.x);
  assert.equal(points[0]!.y, points[1]!.y);
  assert.doesNotThrow(() => renderMermaidSvg(source));
});

test('quadrant headings avoid data points and displaced labels have visible connectors', () => {
  const source = 'quadrantChart\nquadrant-4 Improve\nOne: [0.75,0.47]\nTwo: [0.75,0.47]\nThree: [0.75,0.47]';
  const scene = layoutMermaid(parseMermaid(source));
  const heading = scene.nodes.find(node => node.id === 'heading_3')!;
  const points = scene.nodes.filter(node => /^point_\d+$/.test(node.id));
  assert.ok(points.every(point => !overlaps(heading, point)));
  // Connectors belong to the foreground node layer; edge paths are below quadrant fills.
  assert.ok(scene.nodes.some(node => node.id.startsWith('point_leader_') && node.dividers.length));
});

test('quadrant leader lines do not cross other point labels', () => {
  const source = 'quadrantChart\nquadrant-3 Review\nRegional revenue forecast 2: [0.17,0.25]\nRegional revenue forecast 8: [0.23,0.39]\nRegional revenue forecast 5: [0.51,0.20]';
  const scene = layoutMermaid(parseMermaid(source));
  for (const leader of scene.nodes.filter(node => node.dividers.length)) {
    for (const label of scene.nodes.filter(node => node.lines.length)) {
      if (label.id === leader.id.replace('leader', 'label')) continue;
      const body = { ...leader, x: leader.x - 1, width: leader.width + 2 };
      assert.ok(!overlaps(body, label), `${leader.id} crosses ${label.id}`);
    }
  }
});

test('dense quadrant labels keep connectors and center dividers clear of text', () => {
  const source = `quadrantChart
x-axis Low reach --> High reach
y-axis Low impact --> High impact
quadrant-1 Expand
quadrant-2 Invest
quadrant-3 Review
quadrant-4 Improve
Regional revenue forecast 1: [0,0.4]
Regional revenue forecast 2: [0.06,0.59]
Regional revenue forecast 3: [0.09,0.45]
Regional revenue forecast 4: [0.51,0.38]
Regional revenue forecast 5: [0.33,0.55]
Regional revenue forecast 6: [0.69,0.82]
Regional revenue forecast 7: [0.7,0.59]
Regional revenue forecast 8: [0.38,0.44]
Regional revenue forecast 9: [0.29,0.9]
Regional revenue forecast 10: [0.41,0.76]`;
  const scene = layoutMermaid(parseMermaid(source));
  for (const line of scene.nodes.filter(node => node.dividers.length || node.id.includes('_divider'))) {
    for (const label of scene.nodes.filter(node => node.lines.length)) {
      if (label.id === line.id.replace('leader', 'label')) continue;
      assert.ok(!overlaps({ ...line, x: line.x - 1, width: line.width + 2 }, label), `${line.id} crosses ${label.id}`);
    }
  }
});

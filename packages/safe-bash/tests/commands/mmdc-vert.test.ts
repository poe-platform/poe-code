import assert from 'node:assert/strict';
import test from 'node:test';
import { evalSyncMmdc, layoutMermaid, parseMermaid, renderMermaidSvg } from '../../src/commands/mmdc/index.js';

test('bundled mmdc renders vertical Gantt references through public and sync entry points', () => {
  const source = 'gantt\nPlan :a, 2026-01-01, 6d\nRelease :vert, b, 2026-01-03, 0d';
  const svg = renderMermaidSvg(source).svg;
  assert.ok(svg.includes('Release'));
  assert.ok(svg.includes('gantt-vert'));
  assert.equal(evalSyncMmdc(new TextEncoder().encode(source), ['-i', '-', '-o', '-']), svg);
  const scene = layoutMermaid(parseMermaid(source));
  const bar = scene.nodes.find(node => node.id === 'a')!;
  const marker = scene.nodes.find(node => node.id === 'b')!;
  assert.equal(marker.x, bar.x + bar.width / 3);
  assert.ok(marker.y < bar.y && marker.y + marker.height > bar.y + bar.height);
  assert.ok(!scene.nodes.some(node => node.id === 'schedule_b'));
});

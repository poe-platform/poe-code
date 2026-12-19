import assert from 'node:assert/strict';
import { test } from 'node:test';
import { layoutMermaid, parseMermaid, renderMermaidSvg, serializeSceneToSvg } from './index.js';

// Mermaid 11.12.0 ganttRenderer centers milestones at start + duration / 2.
for (const [duration, center] of [[0, 284], [2, 384], [4, 484]] as const) {
  test(`Gantt ${duration}d milestone is centered at x=${center}`, () => {
    const source = `gantt\nPlan :a, 2026-01-01, 6d\nRelease :milestone, b, 2026-01-02, ${duration}d`;
    const document = parseMermaid(source);
    const task = document.tasks!.find(task => task.id === 'b')!;
    assert.equal(task.start, Date.UTC(2026, 0, 2));
    assert.equal(task.end, Date.UTC(2026, 0, 2 + duration));
    const scene = layoutMermaid(document);
    const plan = scene.nodes.find(node => node.id === 'a')!;
    assert.equal(plan.x, 184);
    assert.equal(plan.width, 600);
    const milestone = scene.nodes.find(node => node.id === 'b')!;
    assert.equal(milestone.shape, 'diamond');
    assert.equal(milestone.width, 16);
    assert.equal(milestone.x + milestone.width / 2, center);
    const expected = { ...scene, nodes: scene.nodes.map(node => node.id === 'b' ? { ...node, x: center - 8 } : node) };
    assert.equal(renderMermaidSvg(source).svg, serializeSceneToSvg(expected));
  });
}

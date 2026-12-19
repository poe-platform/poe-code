import assert from 'node:assert/strict';
import { test } from 'node:test';
import { layoutMermaid, parseMermaid, renderMermaidSvg, renderMermaidSvgAsync } from './index.js';

const plan = 'gantt\nPlan :a, 2026-01-01, 6d';
const source = `${plan}\nRelease :vert, b, 2026-01-03, 0d`;

// Reference: Mermaid 11.12.0 Gantt vert tasks span the chart without a row.
test('Gantt vert markers use UTC dates and span the chart at the scheduled position', () => {
  const document = parseMermaid(source);
  assert.equal(document.tasks![1]!.start, Date.UTC(2026, 0, 3));
  assert.equal(document.tasks![1]!.end, Date.UTC(2026, 0, 3));
  const scene = layoutMermaid(document);
  const control = layoutMermaid(parseMermaid(plan));
  const bar = scene.nodes.find(node => node.id === 'a')!;
  const marker = scene.nodes.find(node => node.id === 'b')!;
  assert.equal(marker.x, bar.x + bar.width / 3);
  assert.ok(marker.width < 3);
  assert.ok(marker.y < bar.y);
  assert.ok(marker.y + marker.height >= bar.y + bar.height);
  assert.equal(marker.y + marker.height, scene.height - scene.padding - 24);
  assert.equal(scene.height, control.height + 24, "only a shared marker caption band is added");
  assert.deepEqual(bar, control.nodes.find(node => node.id === 'a'));
  assert.ok(!scene.nodes.some(node => node.id === 'schedule_b'));
  const label = scene.nodes.find(node => node.id === 'label_b')!;
  assert.equal(label.lines[0]!.x, marker.x);
  const svg = renderMermaidSvg(source).svg;
  assert.ok(svg.includes('Release'));
  assert.ok(svg.includes(`data-id="b"><rect x="${marker.x}" y="${marker.y}"`));
});

test('Gantt vertical markers do not consume rows or introduce section headings', () => {
  const control = 'gantt\nsection Work\nPlan :a, 2026-01-01, 6d\nNext :c, after a, 1d';
  const marked = 'gantt\nsection Reference\nRelease :crit, vert, b, 2026-01-03, 0d\nsection Work\nPlan :a, 2026-01-01, 6d\nNext :c, after a, 1d';
  const scene = layoutMermaid(parseMermaid(marked));
  const baseline = layoutMermaid(parseMermaid(control));
  assert.equal(scene.height, baseline.height + 24);
  for (const id of ['a', 'c']) assert.deepEqual(scene.nodes.find(node => node.id === id), baseline.nodes.find(node => node.id === id));
  assert.ok(!scene.nodes.some(node => node.lines.some(line => line.text === 'Reference')));
  const marker = scene.nodes.find(node => node.id === 'b')!;
  assert.equal(marker.fill, '#dc2626');
  assert.ok(marker.y + marker.height > scene.nodes.find(node => node.id === 'c')!.y);
});

test('Gantt attachment controls retain durations, dependencies, and milestone rows', () => {
  for (const [schedule, duration] of [['2024-01-31, 1d', 86400000], ['2024-01-31, 1m', 60000], ['2026-01-01, 2026-01-03', 172800000]] as const) {
    const document = parseMermaid(`gantt\nPlan :a, ${schedule}`);
    assert.equal(document.tasks![0]!.end - document.tasks![0]!.start, duration);
    assert.equal(layoutMermaid(document).nodes.find(node => node.id === 'a')!.width, 600);
    assert.ok(renderMermaidSvg(`gantt\nPlan :a, ${schedule}`).svg.includes('Plan'));
  }
  const tasks = parseMermaid('gantt\nStart :a, 2026-01-01, 1d\nNext :b, after a, 1d').tasks!;
  assert.equal(tasks[1]!.start, tasks[0]!.end);
  const scene = layoutMermaid(parseMermaid(`${plan}\nRelease :milestone, b, 2026-01-02, 0d`));
  const marker = scene.nodes.find(node => node.id === 'b')!;
  assert.equal(marker.shape, 'diamond');
  assert.equal(marker.width, 16);
  assert.ok(marker.y > scene.nodes.find(node => node.id === 'a')!.y);
});

test('Gantt vertical markers retain limits, dependencies, and async rendering', async () => {
  const linked = `${source}\nNext :c, after b, 1d\nclick b href "https://example.com"`;
  assert.equal(parseMermaid(linked).tasks![2]!.start, Date.UTC(2026, 0, 3));
  assert.ok(renderMermaidSvg(linked).svg.includes('href="https://example.com"'));
  assert.equal((await renderMermaidSvgAsync(linked)).svg, renderMermaidSvg(linked).svg);
  assert.throws(() => parseMermaid(source, { limits: { maxNodes: 1 } }), { code: 'E_LIMIT' });
  assert.throws(() => renderMermaidSvg(source, { limits: { maxWork: 1 } }), { code: 'E_LIMIT' });
  assert.throws(() => renderMermaidSvg(source, { limits: { maxMemoryBytes: 1 } }), { code: 'E_LIMIT' });
  const onlyMarker = layoutMermaid(parseMermaid('gantt\nRelease :vert, 2026-01-03, 0d'));
  assert.ok(onlyMarker.nodes.every(node => Number.isFinite(node.x) && Number.isFinite(node.height)));
});

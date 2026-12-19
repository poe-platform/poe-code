import assert from 'node:assert/strict';
import { test } from 'node:test';
import { layoutMermaid, parseMermaid, renderMermaidSvg } from './index.js';

// Mermaid 11.12.0 ganttDb uses Day.js calendar addition for M and y.
for (const [start, duration, end] of [
  ['2024-01-31', '1M', '2024-02-29T00:00:00.000Z'],
  ['2023-01-31', '1M', '2023-02-28T00:00:00.000Z'],
  ['2024-02-29', '1y', '2025-02-28T00:00:00.000Z'],
  ['2024-02-29', '4y', '2028-02-29T00:00:00.000Z'],
  ['2024-01-31', '2M', '2024-03-31T00:00:00.000Z'],
  ['2024-12-31', '2M', '2025-02-28T00:00:00.000Z'],
  ['2024-01-31', '0M', '2024-01-31T00:00:00.000Z'],
  ['2024-02-29', '0y', '2024-02-29T00:00:00.000Z'],
  ['2024-01-31', '1d', '2024-02-01T00:00:00.000Z'],
  ['2024-01-31', '1m', '2024-01-31T00:01:00.000Z']
] as const) {
  test(`Gantt ${start} plus ${duration} ends at ${end}`, () => {
    const source = `gantt\nPlan :a, ${start}, ${duration}`;
    const document = parseMermaid(source);
    assert.equal(document.tasks![0]!.start, Date.parse(start));
    assert.equal(document.tasks![0]!.end, Date.parse(end));
    const node = layoutMermaid(document).nodes.find(node => node.id === 'a')!;
    assert.ok(Number.isFinite(node.x) && Number.isFinite(node.width) && node.width > 0);
    assert.ok(renderMermaidSvg(source).svg.includes('Plan'));
  });
}

test('Gantt calendar durations retain UTC time and resolve dependent and implicit starts', () => {
  const tasks = parseMermaid(`gantt
    dateFormat YYYY-MM-DD HH:mm:ss
    First :a, 2024-01-31 12:34:56, 1M
    Second :b, after a, 1y
    Third :1M`).tasks!;
  assert.deepEqual(tasks.map(({ start, end }) => [new Date(start).toISOString(), new Date(end).toISOString()]), [
    ['2024-01-31T12:34:56.000Z', '2024-02-29T12:34:56.000Z'],
    ['2024-02-29T12:34:56.000Z', '2025-02-28T12:34:56.000Z'],
    ['2025-02-28T12:34:56.000Z', '2025-03-28T12:34:56.000Z']
  ]);
});

test('Gantt calendar durations start after excluded dates and extend over excluded days', () => {
  const task = parseMermaid('gantt\nexcludes 2024-01-31, 2024-02-02\nPlan :a, 2024-01-31, 1M').tasks![0]!;
  assert.equal(task.start, Date.UTC(2024, 1, 1));
  assert.equal(task.end, Date.UTC(2024, 2, 2));
});

test('Gantt calendar durations retain date-range and work limits', () => {
  for (const duration of ['10000000M', '10000000y', '-1M', '1.2.3y']) {
    assert.throws(() => parseMermaid(`gantt\nPlan :2024-01-31, ${duration}`), { code: 'E_SYNTAX' });
  }
  assert.throws(() => parseMermaid('gantt\nexcludes weekends\nPlan :2024-01-31, 1000y', { limits: { maxWork: 100 } }), { code: 'E_LIMIT' });
});

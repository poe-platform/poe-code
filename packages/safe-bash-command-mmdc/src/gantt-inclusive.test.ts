import assert from 'node:assert/strict';
import { test } from 'node:test';
import { layoutMermaid, parseMermaid, renderMermaidSvg } from './index.js';

test('Gantt inclusive end dates extend explicit dates and dependent starts by one UTC day', () => {
  for (const inclusive of [false, true]) {
    const source = `gantt\n${inclusive ? 'inclusiveEndDates\n' : ''}Plan :a, 2026-01-01, 2026-01-03\nNext :b, after a, 1d`;
    const document = parseMermaid(source);
    assert.deepEqual(document.tasks?.map(({ start, end }) => [start, end]), [
      [Date.UTC(2026, 0, 1), Date.UTC(2026, 0, inclusive ? 4 : 3)],
      [Date.UTC(2026, 0, inclusive ? 4 : 3), Date.UTC(2026, 0, inclusive ? 5 : 4)]
    ]);
    const scene = layoutMermaid(document);
    const plan = scene.nodes.find(node => node.id === 'a')!;
    const next = scene.nodes.find(node => node.id === 'b')!;
    assert.equal(plan.width / next.width, inclusive ? 3 : 2);
    assert.equal(next.x, plan.x + plan.width);
    const svg = renderMermaidSvg(source).svg;
    assert.ok(svg.includes('Plan') && svg.includes('Next'));
    assert.ok(svg.includes(inclusive ? '2026-01-04' : '2026-01-03'));
  }
});

test('Gantt inclusive dates preserve duration and zero-duration milestone controls', () => {
  for (const schedule of [
    'Plan :a, 2024-01-31, 1d',
    'Plan :a, 2024-01-31, 1m',
    'Start :a, 2026-01-01, 1d\nNext :b, after a, 1d',
    'Plan :a, 2026-01-01, 6d\nRelease :milestone, b, 2026-01-02, 0d',
    'excludes weekends\nPlan :a, 2026-01-09, 2d'
  ]) {
    const control = `gantt\n${schedule}`;
    const inclusive = `gantt\ninclusiveEndDates\n${schedule}`;
    assert.deepEqual(parseMermaid(inclusive).tasks, parseMermaid(control).tasks);
    assert.deepEqual(layoutMermaid(parseMermaid(inclusive)).nodes, layoutMermaid(parseMermaid(control)).nodes);
    assert.equal(renderMermaidSvg(inclusive).svg, renderMermaidSvg(control).svg);
  }
});

test('Gantt inclusive dates use custom formats and calendar days across month and DST boundaries', () => {
  for (const [format, start, end, expected] of [
    ['DD/MM/YYYY', '28/02/2024', '29/02/2024', Date.UTC(2024, 2, 1)],
    ['YYYY-MM-DD HH:mm', '2026-03-07 12:00', '2026-03-08 12:00', Date.UTC(2026, 2, 9, 12)],
    ['YYYY-MM-DD', '2026-01-09', '2026-01-10', Date.UTC(2026, 0, 11)]
  ] as const) {
    const task = parseMermaid(`gantt\ninclusiveEndDates\ndateFormat ${format}\nexcludes weekends\nPlan :a, ${start}, ${end}`).tasks![0]!;
    assert.equal(task.end, expected);
  }
});

test('Gantt inclusive dates retain date range, work and output limits', () => {
  assert.throws(() => parseMermaid('gantt\ninclusiveEndDates\ndateFormat x\nPlan :0, 8640000000000000'), { code: 'E_SYNTAX' });
  const source = 'gantt\ninclusiveEndDates\nPlan :a, 2026-01-01, 2026-01-03';
  assert.throws(() => parseMermaid(source, { limits: { maxWork: 1 } }), { code: 'E_LIMIT' });
  assert.throws(() => renderMermaidSvg(source, { limits: { maxOutputBytes: 1 } }), { code: 'E_LIMIT' });
});

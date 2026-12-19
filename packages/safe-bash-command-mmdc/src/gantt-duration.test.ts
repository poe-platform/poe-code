import assert from 'node:assert/strict';
import { test } from 'node:test';
import { layoutMermaid, parseMermaid, renderMermaidSvg } from './index.js';

// Mermaid 11.12.0 uses Day.js add: round days after converting weeks to days.
for (const [duration, expectedEnd] of [
  ['1.5d', '2024-02-02T00:00:00.000Z'],
  ['0.5w', '2024-02-04T00:00:00.000Z'],
  ['0.49d', '2024-01-31T00:00:00.000Z'],
  ['0.5d', '2024-02-01T00:00:00.000Z'],
  ['0.2w', '2024-02-01T00:00:00.000Z'],
  ['1d', '2024-02-01T00:00:00.000Z'],
  ['1m', '2024-01-31T00:01:00.000Z'],
  ['1.5h', '2024-01-31T01:30:00.000Z'],
  ['1.5m', '2024-01-31T00:01:30.000Z'],
  ['1.5s', '2024-01-31T00:00:01.500Z']
] as const) {
  test(`Gantt ${duration} follows Mermaid calendar arithmetic`, () => {
    const task = parseMermaid(`gantt\nPlan :a, 2024-01-31, ${duration}`).tasks![0]!;
    assert.equal(task.start, Date.UTC(2024, 0, 31));
    assert.equal(new Date(task.end).toISOString(), expectedEnd);
  });
}

for (const [duration, rounded] of [['1.5d', '2d'], ['0.5w', '4d']] as const) {
  test(`Gantt ${duration} layout and SVG use the rounded schedule`, () => {
    const source = `gantt\nPlan :a, 2024-01-31, ${duration}\nNext :b, after a, 1d`;
    const expected = source.replace(duration, rounded);
    assert.deepEqual(layoutMermaid(parseMermaid(source)).nodes, layoutMermaid(parseMermaid(expected)).nodes);
    assert.equal(renderMermaidSvg(source).svg, renderMermaidSvg(expected).svg);
  });
}

test('Gantt rounded days preserve UTC time across a daylight-saving boundary', () => {
  const task = parseMermaid('gantt\ndateFormat YYYY-MM-DD HH:mm\nPlan :a, 2024-03-09 12:30, 1.5d').tasks![0]!;
  assert.equal(new Date(task.end).toISOString(), '2024-03-11T12:30:00.000Z');
});

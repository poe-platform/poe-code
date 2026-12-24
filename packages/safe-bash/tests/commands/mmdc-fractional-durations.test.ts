import assert from 'node:assert/strict';
import test from 'node:test';
import { evalSyncMmdc, parseMermaid } from '../../src/commands/mmdc/index.js';

test('installed mmdc rounds fractional days and weeks through public command entry points', () => {
  const source = 'gantt\nDays :a, 2024-01-31, 1.5d\nWeeks :b, 2024-01-31, 0.5w';
  assert.deepEqual(parseMermaid(source).tasks!.map(task => new Date(task.end).toISOString()), [
    '2024-02-02T00:00:00.000Z',
    '2024-02-04T00:00:00.000Z'
  ]);
  const svg = evalSyncMmdc(new TextEncoder().encode(source), ['-i', '-', '-o', '-']);
  assert.ok(svg!.includes('2024-01-31 → 2024-02-02'));
  assert.ok(svg!.includes('2024-01-31 → 2024-02-04'));
});

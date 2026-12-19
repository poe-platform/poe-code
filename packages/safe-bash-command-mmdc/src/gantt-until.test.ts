import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultMermaidLimits, MermaidBudget } from './contracts.js';
import { layoutMermaid, parseMermaid, renderMermaidSvg, renderMermaidSvgAsync } from './index.js';
import { parseGantt } from './parsers/gantt.js';
import { drainWork } from './work.js';

// Mermaid 11.12.0: until uses the earliest referenced start; after uses the latest end.
const references = 'Finish :b, 2026-01-10, 1d\nEarly :c, 2026-01-08, 1d';

for (const [dependencies, endDay] of [['b', 10], ['b c', 8], ['c b', 8]] as const) {
  test(`Gantt until ${dependencies} resolves dates, layout, and SVG`, () => {
    const source = `gantt\n${dependencies === 'b' ? references.split('\n')[0] : references}\nPlan :a, 2026-01-01, until ${dependencies}`;
    const document = parseMermaid(source);
    const task = document.tasks!.find(task => task.id === 'a')!;
    assert.equal(task.start, Date.UTC(2026, 0, 1));
    assert.equal(task.end, Date.UTC(2026, 0, endDay));
    const scene = layoutMermaid(document);
    const plan = scene.nodes.find(node => node.id === 'a')!;
    const target = scene.nodes.find(node => node.id === (endDay === 10 ? 'b' : 'c'))!;
    assert.equal(plan.x + plan.width, target.x);
    const svg = renderMermaidSvg(source).svg;
    assert.ok(svg.includes('Plan'));
    assert.ok(svg.includes(`2026-01-01 → 2026-01-${String(endDay).padStart(2, '0')}`));
  });
}

test('Gantt after still uses the latest end and supports an until endpoint', () => {
  const source = `gantt\n${references}\nNext :after b c, 1d`;
  assert.equal(parseMermaid(source).tasks!.at(-1)!.start, Date.UTC(2026, 0, 11));
  const combined = 'gantt\nStart :s, 2026-01-01, 1d\nFinish :f, 2026-01-10, 1d\nPlan :a, after s, until f';
  assert.deepEqual(parseMermaid(combined).tasks!.map(({ start, end }) => [start, end]).at(-1), [Date.UTC(2026, 0, 2), Date.UTC(2026, 0, 10)]);
  // Passing after control from the original report.
  const control = 'gantt\nStart :a, 2026-01-01, 1d\nNext :b, after a, 1d';
  assert.equal(parseMermaid(control).tasks![1]!.end, Date.UTC(2026, 0, 3));
  assert.ok(renderMermaidSvg(control).svg.includes('2026-01-02 → 2026-01-03'));
});

test('Gantt until keeps referenced UTC endpoints across exclusions and implicit starts', async () => {
  const source = 'gantt\nexcludes weekends\nFinish :f, 2026-01-10, 2026-01-11\nStart :s, 2026-01-01, 1d\nPlan :a, until f';
  const task = parseMermaid(source).tasks!.at(-1)!;
  assert.equal(task.start, Date.UTC(2026, 0, 2));
  assert.equal(task.end, Date.UTC(2026, 0, 10));
  assert.equal((await renderMermaidSvgAsync(source)).svg, renderMermaidSvg(source).svg);
});

test('Gantt until rejects missing, forward, and backwards dependencies', () => {
  for (const endpoint of ['until', 'until missing', 'until b missing', 'until a']) {
    assert.throws(() => parseMermaid(`gantt\n${references}\nPlan :a, 2026-01-01, ${endpoint}`), { code: 'E_SYNTAX' });
  }
  assert.throws(() => parseMermaid('gantt\nPlan :a, 2026-01-01, until b\nFinish :b, 2026-01-10, 1d'), { code: 'E_SYNTAX' });
  assert.throws(() => parseMermaid(`gantt\n${references}\nPlan :a, 2026-01-09, until b c`), { code: 'E_SYNTAX' });
});

test('Gantt until meters dependency lookups before retaining the dependent task', () => {
  const statements = `gantt\n${references}\nPlan :a, 2026-01-01, until b c`.split('\n').map((text, index) => ({ text, line: index + 1, column: 1, offset: 0 }));
  const maxWork = statements[1]!.text.length + statements[2]!.text.length + 1;
  const budget = new MermaidBudget({ ...defaultMermaidLimits, maxWork });
  assert.throws(() => drainWork(parseGantt(statements, budget)), { code: 'E_LIMIT', limit: 'maxWork' });
  assert.equal(budget.snapshot().nodes, 2);
});

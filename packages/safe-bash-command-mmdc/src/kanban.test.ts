import assert from 'node:assert/strict';
import { test } from 'node:test';
import reference from '../testdata/kanban-mermaid-13.json' with { type: 'json' };
import { parseMermaid } from './parser.js';
import { layoutMermaid } from './layout.js';
import { MermaidBudget, admitMermaidLimits } from './contracts.js';
import { parseMermaidSteps } from './parser.js';
import { renderMermaidSvg } from './index.js';

for (const fixture of reference.cases) {
  test(`Kanban Mermaid 13.0.0 reference: ${fixture.name}`, () => {
    if (!fixture.accepted) {
      assert.throws(() => parseMermaid(fixture.source), /requires data/);
      return;
    }
    const document = parseMermaid(fixture.source);
    assert.equal(document.family, 'kanban');
    const scene = layoutMermaid(document);
    assert.deepEqual(scene.nodes.flatMap(n => n.lines.map(l => l.text)).sort(), fixture.texts!.slice().sort());
    assert.equal(scene.groups.length, fixture.columns!.length);
    for (const card of scene.nodes.filter(n => n.groupId)) {
      const column = scene.groups.find(g => g.id === card.groupId)!;
      assert.ok(card.x > column.x && card.x + card.width < column.x + column.width);
      assert.ok(card.y > column.y && card.y + card.height < column.y + column.height);
    }
    const rendered = renderMermaidSvg(fixture.source);
    assert.ok(rendered.svg.includes('mmdc-node'));
  });
}

test('Kanban preserves column membership and card ordering', () => {
  const scene = layoutMermaid(parseMermaid(reference.cases[1]!.source));
  const [todo, done] = scene.groups;
  assert.ok(todo!.x < done!.x);
  const cards = scene.nodes.filter(n => n.groupId === 'todo');
  assert.deepEqual(cards.map(n => n.id), ['task', 'next']);
  assert.ok(cards[0]!.y + cards[0]!.height < cards[1]!.y);
  assert.equal(scene.edges.length, 0);
  const metadata = layoutMermaid(parseMermaid(reference.cases[2]!.source));
  assert.equal(metadata.nodes.find(n => n.id === 'task')!.stroke, '#f97316');
});

test('Kanban rejects malformed data and preserves budgets and cooperative cancellation', () => {
  for (const source of ['kanban\n todo[Todo', 'kanban\n todo[Todo]\n  x[one]\n  x[two]', 'kanban\n todo\n  task@{priority: [High]}']) {
    assert.throws(() => parseMermaid(source));
  }
  const source = reference.cases[1]!.source;
  for (const limits of [{ maxNodes: 1 }, { maxLabelBytes: 2 }, { maxWork: 1 }, { maxMemoryBytes: 1 }]) {
    assert.throws(() => renderMermaidSvg(source, { limits }), /limit|budget/i);
  }
  assert.throws(() => renderMermaidSvg(source, { limits: { maxOutputBytes: 1 } }), /limit/i);
  const controller = new AbortController();
  const budget = new MermaidBudget(admitMermaidLimits(), controller.signal);
  const steps = parseMermaidSteps(source, { budget });
  steps.next(); controller.abort();
  assert.throws(() => { while (!steps.next().done) { /* Drain cooperative parsing. */ } }, /cancelled/);
});

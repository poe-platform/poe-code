import assert from 'node:assert/strict';
import { test } from 'node:test';
import reference from './treemap-mermaid-13.json' with { type: 'json' };
import { parseMermaid, parseMermaidSteps } from './parser.js';
import { layoutMermaid, layoutMermaidSteps } from './layout.js';
import { escapeXml, serializeSceneToSvg } from './svg.js';
import { renderMermaidSvg, renderMermaidSvgAsync, runMmdc } from './command.js';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createCommandArguments } from 'safe-bash-contracts/command';
import { admitMermaidLimits, MermaidBudget } from './contracts.js';

const source = reference.cases[0]!.source;

test('treemap renders nested labels and areas proportional to values', () => {
  const document = parseMermaid(source);
  assert.equal(document.family, 'treemap');
  const scene = layoutMermaid(document);
  const [root, a, b] = scene.nodes;
  assert.ok(root && a && b);
  assert.ok(a.x >= root.x && a.y > root.y);
  assert.ok(b.x + b.width <= root.x + root.width);
  assert.ok(Math.abs(a.width * a.height / (b.width * b.height) - 5 / 3) < 1e-9);
  assert.equal(scene.edges.length, 0);
  const svg = serializeSceneToSvg(scene);
  for (const text of ['Root', 'A', 'B', '5', '3', '8']) assert.ok(svg.includes(`>${text}</text>`));
});

test('recorded Mermaid 13 acceptance and rendered content', () => {
  for (const item of reference.cases) {
    if (!item.accepted) {
      assert.throws(() => parseMermaid(item.source), { code: 'E_SYNTAX' }, item.id);
      continue;
    }
    const { svg } = renderMermaidSvg(item.source);
    for (const text of item.texts ?? []) assert.ok(svg.includes(`>${escapeXml(text)}</text>`), `${item.id}: ${text}`);
    assert.ok(!svg.includes('NaN') && !svg.includes('Infinity'));
  }
});

test('treemap parsing, layout and serialization retain resource limits', () => {
  for (const limits of [{ maxNodes: 2 }, { maxDepth: 1 }, { maxLabelBytes: 2 }, { maxWork: 4 }, { maxMemoryBytes: 32 }]) {
    assert.throws(() => parseMermaid(source, { limits }), { code: 'E_LIMIT' });
  }
  const document = parseMermaid(source);
  assert.throws(() => layoutMermaid(document, { budget: new MermaidBudget(admitMermaidLimits({ maxWork: 1 })) }), { code: 'E_LIMIT' });
  assert.throws(() => serializeSceneToSvg(layoutMermaid(document), new MermaidBudget(admitMermaidLimits({ maxOutputBytes: 10 }))), { code: 'E_LIMIT' });
  for (const invalid of ['"<script>bad</script>": 1', '"A": Infinity', '"A": 1.2.3']) {
    assert.throws(() => parseMermaid(`treemap-beta\n${invalid}`));
  }
});

test('treemap yields and observes cancellation during parsing and layout', () => {
  for (const stage of ['parse', 'layout']) {
    const controller = new AbortController();
    const budget = new MermaidBudget(undefined, controller.signal);
    const steps = stage === 'parse' ? parseMermaidSteps(source, { budget }) : layoutMermaidSteps(parseMermaid(source), { budget });
    assert.equal(steps.next().done, false);
    while (stage === 'parse' ? budget.snapshot().nodes === 0 : budget.snapshot().work < 2) assert.equal(steps.next().done, false);
    controller.abort();
    assert.throws(() => { while (!steps.next().done) { /* drain to the next budget checkpoint */ } }, { code: 'E_CANCELLED' });
  }
});

test('nested sections retain containment, duplicate labels, and direct layout budgets', () => {
  const document = parseMermaid('treemap\n"Root"\n  "Group"\n    "Same": 2\n    "Same": 1\n  "Other": 3');
  const scene = layoutMermaid(document);
  const [, group, a, b, other] = scene.nodes;
  assert.ok(group && a && b && other);
  for (const node of [a, b]) assert.ok(node.x >= group.x && node.y >= group.y && node.x + node.width <= group.x + group.width && node.y + node.height <= group.y + group.height);
  assert.ok(other.x >= group.x + group.width || other.y >= group.y + group.height);
  assert.throws(() => layoutMermaid(document, { limits: { maxMemoryBytes: 1 } }), { code: 'E_LIMIT' });
  assert.throws(() => layoutMermaid(document, { signal: AbortSignal.abort() }), { code: 'E_CANCELLED' });
});

test('public async SDK and command publish treemaps while failures preserve output', async () => {
  const expected = renderMermaidSvg(source).svg;
  assert.equal((await renderMermaidSvgAsync(source)).svg, expected);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/in.mmd', new TextEncoder().encode(source));
  const carrier = createCommandArguments(['-i', '/in.mmd', '-o', '/out.svg', '-q']);
  const context = {
    command: 'mmdc', args: carrier.args, argumentValues: carrier, cwd: '/', env: {},
    signal: new AbortController().signal, fs,
    stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write() {} }, registerCleanup() {}
  };
  assert.equal((await runMmdc(context)).exitCode, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out.svg')), expected);
  assert.equal((await runMmdc(context, { limits: { maxNodes: 2 } })).exitCode, 1);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out.svg')), expected);
});

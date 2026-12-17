import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';
import { createPlaywrightCli } from './index.js';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, toByteSource } from 'safe-bash-contracts';
import { createSnapshotEngine } from './playwright/snapshot.js';
import type { PlaywrightElementHandle, PlaywrightFrame, PlaywrightPage, PlaywrightSnapshotHandle, SnapshotNode } from './playwright/adapter.js';

function fixture() {
  const nodes: SnapshotNode[] = [];
  const element = (role: string, name: string, parentElement?: SnapshotNode) => {
    const node = {
      tagName: 'DIV', textContent: name, innerText: name, isConnected: true,
      firstChild: { nodeType: 3, textContent: name }, parentElement: parentElement ?? null,
      getAttribute: (key: string) => ({ role, 'aria-label': name }[key] ?? null),
      getBoundingClientRect: () => ({ x: 1.4, y: 2.6, width: 30.2, height: 40.8 }),
      querySelectorAll: () => nodes.filter(candidate => {
        for (let parent = candidate.parentElement; parent; parent = parent.parentElement) if (parent === node) return true;
        return false;
      }),
    };
    nodes.push(node);
    return node;
  };
  const root = element('group', 'Main');
  const group = element('group', 'Nested', root);
  const button = element('button', 'Save', group);
  element('button', 'Outside');
  const realm = createContext({ TextEncoder, document: { body: { innerText: '' }, querySelectorAll: () => nodes } });
  const disposed: object[] = [];
  const handles = new Map<SnapshotNode, PlaywrightElementHandle>();
  const frame: PlaywrightFrame = {
    locator() { throw new Error('locator not used by public capture'); },
    async evaluateHandle(callback, input) {
      const create = runInContext(`(${callback.toString()})`, realm) as typeof callback;
      const capsule = create({ ...input, ...('root' in input ? { root: root } : {}) });
      const handle: PlaywrightSnapshotHandle = {
        async evaluate(fn, arg) { return structuredClone(fn(capsule, arg)); },
        async evaluateHandle(fn, slot) {
          const native = handles.get(fn(capsule, slot)!);
          return { asElement: () => native ?? null, async dispose() { if (native) await native.dispose(); } };
        },
        async dispose() { disposed.push(handle); },
      };
      return handle;
    },
  };
  for (const node of nodes) handles.set(node, {
    async evaluate(fn, arg) { return fn(node, arg!); },
    async click() {}, async fill() {}, async dispose() { disposed.push(node); },
    async ownerFrame() { return frame; },
  });
  const page: PlaywrightPage = { frames: () => [frame], locator() { throw new Error('unexpected locator'); },
    on() {}, off() {}, async goto() {}, url: () => 'about:blank', keyboard: { async press() {} },
    async screenshot() { return new Uint8Array(); }, async close() {},
  };
  return { page, root: handles.get(root)!, button: handles.get(button)!, disposed, nodes, frame };
}

// CLI 0.1.20's captured snapshot help permits combining target, depth and boxes;
// boxes are viewport-relative CSS pixels, and depth 0 means unlimited.
test('public snapshot combines root, depth and boxes and keeps usable references', async () => {
  const f = fixture();
  const engine = createSnapshotEngine({});
  try {
    assert.equal(await engine.capture(f.page, undefined, { root: f.root, depth: 1, boxes: true }),
      '- text "Main"\n- group "Main" [ref=e1] [box=1,3,30,41]:\n  - group "Nested" [ref=e2] [box=1,3,30,41]\n');
    assert.equal(await engine.capture(f.page, undefined, { root: f.root, depth: 0 }),
      '- text "Main"\n- group "Main" [ref=e1]:\n  - group "Nested" [ref=e2]:\n    - button "Save" [ref=e3]\n');
    assert.equal(await engine.resolve('e3'), f.button);
    await assert.rejects(engine.resolve('e4'), /not found/);
  } finally { await engine.invalidate(); }
  assert.equal(f.disposed.length, 3);
});

test('public snapshot still captures the whole page and retains native snapshot preference', async () => {
  const f = fixture();
  const engine = createSnapshotEngine({});
  try {
    const text = await engine.capture(f.page);
    assert.ok(text.includes('Outside'));
    assert.ok(text.includes('Save'));
    assert.ok(!text.includes('[box='));
    assert.equal(await engine.capture({ ...f.page, ariaSnapshot: async () => '- text "Native"' }, undefined, { depth: 1, boxes: true }), '- text "Native"');
  } finally { await engine.invalidate(); }
});

test('public snapshot budgets apply to selected references and final box output', async () => {
  const f = fixture();
  const engine = createSnapshotEngine({ maxSnapshotRefs: 2 });
  try {
    assert.ok((await engine.capture(f.page, undefined, { root: f.root, depth: 1 })).includes('Nested'));
    await assert.rejects(engine.capture(f.page, undefined, { root: f.root }), /ref limit/);
    await assert.rejects(engine.resolve('e1'), /not found/);
  } finally { await engine.invalidate(); }
  const bounded = createSnapshotEngine({ maxSnapshotBytes: 50 });
  try {
    await assert.rejects(bounded.capture(f.page, undefined, { root: f.root, depth: 1, boxes: true }), /byte limit/);
    await assert.rejects(bounded.resolve('e1'), /not found/);
  } finally { await bounded.invalidate(); }
});

test('public root capture skips unrelated frames and rejects detached roots', async () => {
  const f = fixture();
  f.page.frames = () => [f.frame, { locator() { throw new Error('unrelated frame'); } }];
  const engine = createSnapshotEngine({});
  try {
    assert.ok((await engine.capture(f.page, undefined, { root: f.root })).includes('Main'));
    Object.defineProperty(f.nodes[0], 'isConnected', { value: false });
    await assert.rejects(engine.capture(f.page, undefined, { root: f.root }), /Snapshot capture failed/);
    await assert.rejects(engine.resolve('e1'), /not found/);
  } finally { await engine.invalidate(); }
});

test('public depth pruning does not read aggregate text or excluded boxes', async () => {
  const f = fixture();
  const [root, group, button] = f.nodes;
  Object.defineProperty(root, 'innerText', { get() { throw new Error('aggregate subtree text is excluded'); } });
  Object.defineProperty(root, 'firstChild', { value: group });
  Object.defineProperty(group, 'firstChild', { value: button });
  Object.defineProperty(button, 'getBoundingClientRect', { value() { throw new Error('excluded box'); } });
  const engine = createSnapshotEngine({ maxSnapshotRefs: 2 });
  try {
    assert.equal(await engine.capture(f.page, undefined, { root: f.root, depth: 1, boxes: true }),
      '- group "Main" [ref=e1] [box=1,3,30,41]:\n  - group "Nested" [ref=e2] [box=1,3,30,41]\n');
  } finally { await engine.invalidate(); }
});


test('snapshot CLI returns successful scoped output through a public-only provider', async () => {
  const f = fixture();
  f.page.locator = selector => {
    assert.equal(selector, '#main');
    return { async click() {}, async fill() {}, async ariaSnapshot() { throw new Error('native snapshots unavailable'); },
      async elementHandle() { return f.root; },
    };
  };
  const context = { pages: () => [f.page], async newPage() { return f.page; }, async close() {}, on() {}, off() {} };
  let releases = 0;
  const cli = createPlaywrightCli({ adapter: { browsers: { chromium: { headed: false } },
    async acquire() { return { context, onClosed: () => () => {}, async release() { releases++; } }; },
  } });
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  await cli.plugin.setup({ commands, use() {}, registerFileSystem() {} });
  const run = async (args: string[]) => {
    let stdout = '', stderr = '';
    const result = await commands.get('playwright-cli')!.execute({ command: 'playwright-cli', args, cwd: '/', env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  };
  try {
    const opened = await run(['open']);
    assert.equal(opened.exitCode, 0, opened.stdout + opened.stderr);
    const captured = await run(['snapshot', '#main', '--depth=1', '--boxes']);
    assert.equal(captured.exitCode, 0, captured.stdout + captured.stderr);
    assert.equal(captured.stderr, '');
    assert.ok(captured.stdout.includes('- group "Main" [ref=e1] [box=1,3,30,41]:'));
    assert.ok(captured.stdout.includes('  - group "Nested" [ref=e2] [box=1,3,30,41]'));
    assert.ok(!captured.stdout.includes('Outside'));
    assert.ok(!captured.stdout.includes('Save'));
    const invalid = await run(['snapshot', '--depth=-1']);
    assert.equal(invalid.exitCode, 1);
    assert.ok(invalid.stdout.includes('Invalid snapshot depth'));
  } finally { await cli.dispose(); }
  assert.equal(releases, 1);
});

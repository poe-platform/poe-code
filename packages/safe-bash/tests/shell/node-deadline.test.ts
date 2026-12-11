import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { Shell } from '../../src/shell/shell.js';
import { ShellLimitError } from '../../src/shell/types.js';
import { createNodeCommand } from '../../src/commands/node/index.js';

const loop = 'const end = Date.now() + 500; while (Date.now() < end) {} console.log("finished");';
const script = `node -e '${loop}'`;
const wallLimit = (error: unknown) => error instanceof ShellLimitError && error.limit === 'maxWallClockMs';

for (const route of ['direct', 'invoke', 'child shell']) {
  test(`${route}: Node observes the original shell wall deadline during synchronous code`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs }).register(createNodeCommand());
    const child = new Shell({ fs }).register(createNodeCommand());
    t.after(async () => { await shell.dispose(); await child.dispose(); await fs.destroy(); });
    assert.equal((await shell.exec('node -e ""')).exitCode, 0);
    let parentSignal: AbortSignal | undefined;
    shell.use((context, next) => { parentSignal ??= context.signal; return next(); });
    shell.register({ name: 'nested', async execute(context) {
      if (route === 'invoke') return context.invoke!('node', ['-e', loop]);
      return child.exec(script, { signal: context.signal, limits: { maxWallClockMs: 10_000, maxCpuMs: Infinity } });
    } });
    const start = performance.now();
    await assert.rejects(shell.exec(route === 'direct' ? script : 'nested', {
      limits: { maxWallClockMs: 100, maxCpuMs: Infinity },
    }), error => {
      assert.ok(wallLimit(error));
      assert.equal(error, parentSignal!.reason);
      return true;
    });
    assert.ok(performance.now() - start < 400, 'stop before the guest loop completes');
  });
}

test('time spent before Node counts against the same deadline', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).register(createNodeCommand());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  assert.equal((await shell.exec('node -e ""')).exitCode, 0);
  shell.register({ name: 'spend', execute() {
    const end = performance.now() + 300;
    while (performance.now() < end) { /* Spend shell time before Node starts. */ }
    return { exitCode: 0 };
  } });
  const start = performance.now();
  await assert.rejects(shell.exec(`spend; ${script}`, { limits: { maxWallClockMs: 400, maxCpuMs: Infinity } }), wallLimit);
  assert.ok(performance.now() - start < 600, 'Node must use the remaining shell time');
});

test('concurrent Node commands keep separate shell budgets', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).register(createNodeCommand());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  assert.equal((await shell.exec('node -e ""')).exitCode, 0);
  const [short, long] = await Promise.allSettled([
    shell.exec(script, { limits: { maxWallClockMs: 100, maxCpuMs: Infinity } }),
    shell.exec('node -p "42"', { limits: { maxWallClockMs: 2000, maxCpuMs: Infinity } }),
  ]);
  assert.equal(short.status, 'rejected');
  if (short.status === 'rejected') assert.ok(wallLimit(short.reason));
  assert.equal(long.status, 'fulfilled');
  if (long.status === 'fulfilled') assert.equal(long.value.stdout, '42\n');
});

test('independently bundled Shell and Node preserve the owning budget failure', async t => {
  const directory = await mkdtemp(fileURLToPath(new URL('../../.deadline-bundle-', import.meta.url)));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const contracts = fileURLToPath(new URL('.', import.meta.resolve('safe-bash-contracts')));
  const shellEntry = fileURLToPath(new URL('../../src/shell/shell.ts', import.meta.url));
  const errorsEntry = fileURLToPath(new URL('../../src/shell/types.ts', import.meta.url));
  const nodeEntry = fileURLToPath(import.meta.resolve('safe-bash-command-node/commands/node/index'));
  const resolveNode = createRequire(nodeEntry).resolve;
  const engine = resolveNode('#node-engine'), wasm = resolveNode('#node-wasm');
  for (const [name, contents] of [
    ['shell', `export { Shell } from ${JSON.stringify(shellEntry)}; export { ShellLimitError } from ${JSON.stringify(errorsEntry)}; export { registerYieldCheckpoint } from "safe-bash-contracts/yield";`],
    ['node', `export { createNodeCommand } from ${JSON.stringify(nodeEntry)}; export { runYieldCheckpoint } from "safe-bash-contracts/yield";`],
  ] as const) {
    await build({ stdin: { contents, resolveDir: fileURLToPath(new URL('../../', import.meta.url)) },
      outfile: `${directory}/${name}.mjs`, bundle: true, platform: 'node', format: 'esm',
      packages: 'external', alias: { 'safe-bash-contracts': contracts, '#node-engine': engine, '#node-wasm': wasm }, external: [engine, wasm],
    });
  }
  const owner = await import(pathToFileURL(`${directory}/shell.mjs`).href);
  const command = await import(pathToFileURL(`${directory}/node.mjs`).href);
  const unrelated = new AbortController();
  let checkpoints = 0;
  owner.registerYieldCheckpoint(unrelated.signal, () => { checkpoints++; });
  command.runYieldCheckpoint(unrelated.signal);
  assert.equal(checkpoints, 0, 'the bundles must have separate private checkpoint registries');
  const fs = createMemoryFuseFileSystem();
  const shell = new owner.Shell({ fs }).register(command.createNodeCommand());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const warmup = await shell.exec('node -e ""');
  assert.equal(warmup.exitCode, 0, warmup.stderr);
  let signal: AbortSignal | undefined;
  shell.use((context: { signal: AbortSignal }, next: () => unknown) => { signal = context.signal; return next(); });
  const start = performance.now();
  await assert.rejects(shell.exec(script, { limits: { maxWallClockMs: 100, maxCpuMs: Infinity } }), error => {
    assert.ok(error instanceof owner.ShellLimitError);
    assert.equal(error, signal!.reason);
    return true;
  });
  assert.ok(performance.now() - start < 400);
});

test('inherited budget checkpoints do not duplicate external checkpoints', async () => {
  const { Budget, resolveLimits } = await import('../../src/shell/runtime.js');
  const { registerYieldCheckpoint, registerInternalYieldCheckpoint, runYieldCheckpoint } = await import('../../src/contracts/yield.js');
  const controller = new AbortController();
  let checks = 0;
  registerYieldCheckpoint(controller.signal, () => { checks++; });
  const budget = new Budget(resolveLimits({}), controller.signal);
  try {
    registerInternalYieldCheckpoint(budget.signal, budget.yieldCheckpoint);
    runYieldCheckpoint(budget.signal);
    assert.equal(checks, 1);
  } finally { budget.close(); }
});

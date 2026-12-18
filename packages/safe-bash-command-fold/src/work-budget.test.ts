import assert from 'node:assert/strict';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createCommandArguments, type CommandContext } from 'safe-bash-contracts/command';
import { FoldError } from './contracts.js';

// Observe the real counters and byte allocations without changing admission or
// throwing from the observer: a late LIMIT must not hide an earlier overspend.
const observationsUrl = 'data:text/javascript,' + encodeURIComponent(`
  export const events = [];
  let engine = 0, overhead = 0;
  export function reset() { engine = overhead = 0; events.length = 0; }
  export function observe(kind, value) {
    if (kind === 'engine') engine = value;
    if (kind === 'overhead') overhead = value;
    events.push({ kind, engine, overhead });
  }
`);
const observations: {
  events: { kind: string; engine: number; overhead: number }[];
  reset(): void;
} = await import(observationsUrl);
const hooks = registerHooks({
  load(url, context, nextLoad) {
    const loaded = nextLoad(url, context);
    const name = new URL(url).pathname.split('/').at(-1);
    if (!url.startsWith(new URL('./', import.meta.url).href) || !['command.ts', 'engine.ts'].includes(name!)) return loaded;
    let source = stripTypeScriptTypes(readFileSync(new URL(url), 'utf8'));
    const debits = name === 'command.ts'
      ? [['overheadWork += amount;', "observe('overhead', overheadWork);"]]
      : [['steps += amount;', "observe('engine', steps);"], ['steps += 5;', "observe('engine', steps);"]];
    for (const [debit, observation] of debits) {
      assert.ok(source.includes(debit!), `Missing work debit: ${debit}`);
      source = source.replaceAll(debit!, `${debit} ${observation}`);
    }
    source = source.replaceAll('new Uint8Array(', "new (observe('allocation'), Uint8Array)(");
    return { ...loaded, source: `import { observe } from ${JSON.stringify(observationsUrl)};\n${source}` };
  },
});
let createFoldCommand: typeof import('./command.js').createFoldCommand;
try { ({ createFoldCommand } = await import('./command.js')); }
finally { hooks.deregister(); }

function fixture(chunks: readonly string[], cancel = false) {
  const input = chunks.map(chunk => new TextEncoder().encode(chunk));
  const output: Uint8Array[] = [];
  const controller = new AbortController();
  const reason = new Error('stop fold');
  let pulls = 0, closes = 0;
  const context: CommandContext = {
    command: 'fold', ...createCommandArguments(['-w1']), cwd: '/', env: { LC_ALL: 'C' },
    fs: {} as CommandContext['fs'], signal: controller.signal,
    stdin: { [Symbol.asyncIterator]() { return {
      async next() { const value = input[pulls++]; return value ? { done: false, value } : { done: true, value: undefined }; },
      async return() { closes++; return { done: true, value: undefined }; },
    }; } },
    stdout: { async write(bytes) { output.push(bytes.slice()); if (cancel) controller.abort(reason); } },
    stderr: { async write() { assert.fail('Unexpected diagnostic'); } },
  };
  return { context, reason, text: () => Buffer.concat(output).toString(), counts: () => ({ pulls, closes }) };
}

for (const { work, chunks, prefix, pulls, width = 1 } of [
  { work: 31, chunks: ['ab'], prefix: '', pulls: 1 },
  { work: 50, chunks: ['ab', 'cd'], prefix: 'a\n', pulls: 2 },
  { work: 42, chunks: ['ab', 'cd'], prefix: '', pulls: 2, width: 80 },
  // The EOF pull leaves too little work for the final output allocation.
  { work: 26, chunks: ['a'], prefix: '', pulls: 2 },
  // Coalescing the second chunk also reduces the work left for EOF.
  { work: 59, chunks: ['ab', 'cd'], prefix: 'a\nb\nc\n', pulls: 3 },
]) {
  test(`invocation work ${work} is admitted before every engine debit and allocation`, async () => {
    observations.reset();
    const f = fixture(chunks);
    Object.assign(f.context, createCommandArguments([`-w${width}`]));
    await assert.rejects(createFoldCommand({ limits: { work } }).execute(f.context) as Promise<unknown>,
      error => error instanceof FoldError && error.code === 'LIMIT');
    assert.equal(f.text(), prefix);
    assert.deepEqual(f.counts(), { pulls, closes: pulls === chunks.length ? 1 : 0 });
    assert.ok(observations.events.some(event => event.kind === 'engine'));
    assert.ok(observations.events.some(event => event.kind === 'allocation'));
    for (const event of observations.events) {
      assert.ok(event.engine + event.overhead <= work, JSON.stringify(event));
    }
  });
}

for (const work of [60, 100, Infinity]) test(`sufficient work ${work} preserves multi-chunk output and EOF`, async () => {
  observations.reset();
  const f = fixture(['ab', 'cd']);
  const result = await createFoldCommand({ limits: { work } }).execute(f.context);
  assert.equal(result.exitCode, 0);
  assert.equal(f.text(), 'a\nb\nc\nd');
  assert.deepEqual(f.counts(), { pulls: 3, closes: 0 });
  for (const event of observations.events) assert.ok(event.engine + event.overhead <= work);
});

test('work admission preserves the cancellation reason and closes the source once', async () => {
  const f = fixture(['ab', 'cd'], true);
  await assert.rejects(createFoldCommand({ limits: { work: 50 } }).execute(f.context) as Promise<unknown>, error => error === f.reason);
  assert.equal(f.text(), 'a\n');
  assert.deepEqual(f.counts(), { pulls: 1, closes: 1 });
});

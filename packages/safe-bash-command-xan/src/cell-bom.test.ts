import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { createXanCommand } from './index.js';
import { Budget, LimitError } from './budget.js';
import { cellText } from './cells.js';
import { defaultLimits } from './options.js';

async function run(args: readonly string[], input: string | Uint8Array, chunkSize: number) {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const original = bytes.slice();
  const fs = createMemoryFuseFileSystem();
  const out: Uint8Array[] = [], err: Uint8Array[] = [];
  let live = 0;
  try {
    const result = await createXanCommand().execute({
      command: 'xan', args: [...args], fs, cwd: '/', env: {},
      signal: new AbortController().signal,
      stdin: (async function* () {
        for (let offset = 0; offset < bytes.length; offset += chunkSize) yield bytes.subarray(offset, offset + chunkSize);
      })(),
      memoryBudget: { reserve(size) { live += size; return () => { live -= size; }; } },
      stdout: { async write(chunk) { out.push(chunk.slice()); } },
      stderr: { async write(chunk) { err.push(chunk.slice()); } },
    });
    assert.equal(live, 0);
    assert.deepEqual(bytes, original);
    return { ...result, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString() };
  } finally { await fs.destroy(); }
}

// Reference behavior from xan 0.61.0: U+FEFF inside a CSV cell is data.
for (const chunkSize of [1, 7, 65536]) {
  for (const value of ['\ufeffAlpha', 'Alpha', 'A\ufeffB', 'Alpha\ufeff', 'É😀']) {
    for (const [args, stdout] of [
      [['select', '-e', 'value as result'], `result\n${value}\n`],
      [['select', '-e', 'len(value) as result'], `result\n${[...value].length}\n`],
      [['select', '-e', 'lower(value) as result'], `result\n${value.toLowerCase()}\n`],
      [['select', 'value'], `value\n${value}\n`],
    ] as const) {
      test(`${args.join(' ')} preserves ${JSON.stringify(value)} with ${chunkSize}-byte chunks`, async () => {
        assert.deepEqual(await run(args, `value\n${value}\n`, chunkSize), { exitCode: 0, stdout, stderr: '' });
      });
    }
  }
  for (const [args, input, stdout] of [
    [['to', 'jsonl'], 'value\n\ufeffAlpha\n', '{"value":"\ufeffAlpha"}\n'],
    [['transform', 'value', 'upper(value)'], 'value\n\ufeffAlpha\n', 'value\n\ufeffALPHA\n'],
    [['filter', 'value eq "Alpha"'], 'value\n\ufeffAlpha\nAlpha\n', 'value\nAlpha\n'],
    [['agg', 'first(value) as first'], 'value\n\ufeffAlpha\n', 'first\n\ufeffAlpha\n'],
    [['select', '-e', 'value as result'], '\ufeffvalue\n\ufeffAlpha\n', 'result\n\ufeffAlpha\n'],
    [['select', '-n', '-e', 'col(0) as result'], '\ufeffAlpha\n', 'Alpha\n'],
    [['select', '-e', 'value as result'], 'id,value\n1,"\ufeffAlpha"\n', 'result\n\ufeffAlpha\n'],
  ] as const) {
    test(`${args.join(' ')} respects cell and file boundaries with ${chunkSize}-byte chunks`, async () => {
      assert.deepEqual(await run(args, input, chunkSize), { exitCode: 0, stdout, stderr: '' });
    });
  }
  test(`invalid UTF-8 after U+FEFF remains an error with ${chunkSize}-byte chunks`, async () => {
    const result = await run(['select', '-e', 'value as result'], Uint8Array.of(
      ...new TextEncoder().encode('value\n\ufeff'), 255, 10,
    ), chunkSize);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, 'xan select: cell is not valid UTF-8\n');
  });
}

test('cell decoding charges all UTF-8 bytes including leading U+FEFF', () => {
  const bytes = new TextEncoder().encode('\ufeffAlpha');
  const budget = new Budget({ ...defaultLimits, maxWork: bytes.length }, new AbortController().signal);
  assert.equal(cellText(bytes, budget), '\ufeffAlpha');
  assert.throws(() => budget.work(), LimitError);
  assert.equal(budget.retained, 0);
  const exhausted = new Budget({ ...defaultLimits, maxWork: bytes.length - 1 }, new AbortController().signal);
  assert.throws(() => cellText(bytes, exhausted), LimitError);
  assert.equal(exhausted.retained, 0);
});

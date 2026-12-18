import assert from 'node:assert/strict';
import test from 'node:test';
import type { CommandContext } from 'safe-bash-contracts/command';
import { CsvBudget, type CsvLimits } from 'safe-bash-csv-engine';
import { csvcut, parseCsvcutArguments } from './command.js';

async function run(args: string[], input = 'a\nx\n', limits: Partial<CsvLimits> = {}) {
  const output: Uint8Array[] = [], errors: Uint8Array[] = [];
  let acquired = 0;
  const context = {
    command: 'csvcut', args, cwd: '/', env: {}, fs: {}, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() { acquired++; yield new TextEncoder().encode(input); } },
    stdout: { async write(bytes: Uint8Array) { output.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { errors.push(bytes.slice()); } }
  } as unknown as CommandContext;
  const { exitCode } = await csvcut(context, undefined, { limits });
  return { exitCode, stdout: Buffer.concat(output).toString(), stderr: Buffer.concat(errors).toString(), acquired };
}

// csvkit 2.2.0 declares type=int for -K/-u/-z; Python 3.14 accepts Unicode Nd digits.
test('Unicode integer options match ASCII values and output', async () => {
  for (const [flag, unicode, ascii, input, expected] of [
    ['-K', '١', '1', 'ignored\na\nx\n', 'a\nx\n'],
    ['-u', '０', '0', 'a\n"x,y"\n', 'a\n"x,y"\n'],
    ['-z', '２', '2', 'a\nxy\n', 'a\nxy\n'],
    ['--skip-lines', '+0_١', '+0_1', 'ignored\na\nx\n', 'a\nx\n'],
    ['--maxfieldsize', '1٢', '12', 'a\nabcdefghijk\n', 'a\nabcdefghijk\n'],
    ['-K', '𝟙', '1', 'ignored\na\nx\n', 'a\nx\n'],
    ['-u', '-０', '-0', 'a\nx\n', 'a\nx\n'],
    ['-K', '\u{10d41}', '1', 'ignored\na\nx\n', 'a\nx\n'],
  ] as const) {
    const actual = await run([flag, unicode], input);
    assert.deepEqual(actual, { exitCode: 0, stdout: expected, stderr: '', acquired: 1 });
    assert.deepEqual(actual, await run([flag, ascii], input));
  }
  assert.deepEqual(await run(['--maxfieldsize=２']), await run(['--maxfieldsize=2']));
  assert.deepEqual(await run(['-u０']), await run(['-u0']));
});

test('Unicode integer grammar rejects nondecimal numerals and unsafe integers before input', async () => {
  for (const value of ['²', '①', 'Ⅳ', '½', '١.٥', '١e٢', '١__٢', '_١', '١_', '٩٠٠٧١٩٩٢٥٤٧٤٠٩٩٢']) {
    const actual = await run(['-K', value]);
    assert.equal(actual.exitCode, 2, value);
    assert.equal(actual.stdout, '');
    assert.equal(actual.acquired, 0);
  }
  const budget = new CsvBudget({}, new AbortController().signal);
  try {
    assert.equal(parseCsvcutArguments(['-K', '٩٠٠٧١٩٩٢٥٤٧٤٠٩٩١'], budget).dialect?.skipLines, Number.MAX_SAFE_INTEGER);
    assert.equal(parseCsvcutArguments(['-K', '-١'], budget).dialect?.skipLines, -1);
  } finally { budget.dispose(); }
});

test('Unicode integer options preserve argument, work, quoting and field limits', async () => {
  for (const limits of [{ argumentBytes: 8 }, { work: 1 }]) {
    const actual = await run(['-K', '١'], 'ignored\na\nx\n', limits);
    assert.equal(actual.exitCode, 1);
    assert.equal(actual.acquired, 0);
    assert.equal(actual.stdout, '');
  }
  assert.equal((await run(['-K', '١'], 'ignored\na\nx\n', { argumentBytes: 9 })).exitCode, 0);
  assert.equal((await run(['-u', '６'])).exitCode, 2);
  for (const [unicode, ascii, limits] of [
    ['２', '2', {}], ['９９９', '999', { fieldBytes: 4 }]
  ] as const) {
    const actual = await run(['-z', unicode], 'a\nxyz\n', limits);
    assert.equal(actual.exitCode, 1);
    assert.deepEqual(actual, await run(['-z', ascii], 'a\nxyz\n', limits));
  }
});


test('decimal conversion work grows linearly and is charged before lookup', () => {
  const work: number[] = [];
  for (const length of [64, 128]) {
    const budget = new CsvBudget({}, new AbortController().signal);
    try {
      assert.equal(parseCsvcutArguments(['-K', '٠'.repeat(length)], budget).dialect?.skipLines, 0);
      work.push(budget.accounting.work);
    } finally { budget.dispose(); }
  }
  assert.ok(work[1]! > work[0]!);
  assert.ok(work[1]! <= work[0]! * 2);
  const budget = new CsvBudget({ work: work[0]! - 1 }, new AbortController().signal);
  try {
    assert.throws(() => parseCsvcutArguments(['-K', '٠'.repeat(64)], budget), /work limit exceeded/);
  } finally { budget.dispose(); }
});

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

// Recorded csvkit 2.2.0 / CPython 3.12 outputs for non-breaking-space operands.
test('non-breaking spaces around integer options preserve CSV output', async () => {
  for (const [flag, value, input] of [
    ['-K', '\u00a00\u00a0', 'id,name,note\n1,A,x\n2,B,y\n'],
    ['-z', '\u00a04\u00a0', 'a,b\nabcd,x\n'],
  ] as const) {
    assert.deepEqual(await run([flag, value], input), {
      exitCode: 0, stdout: input, stderr: '', acquired: 1
    });
  }
});

test('integer whitespace follows Python parsing without accepting embedded spaces', async () => {
  for (const whitespace of [' \t\r\n\v\f', '\u0085', '\u00a0', '\u1680', '\u2003', '\u2028\u2029', '\u202f', '\u205f', '\u3000']) {
    assert.deepEqual(await run(['-u', `${whitespace}0${whitespace}`]), {
      exitCode: 0, stdout: 'a\nx\n', stderr: '', acquired: 1
    });
  }
  for (const value of ['\u00a0', '\u00a0+\u00a0', '1\u00a00', '+\u00a00', '\u00a01_\u00a0', '\ufeff0\ufeff', '\u200b0\u200b', '\u001c0\u001f']) {
    const actual = await run(['-K', value]);
    assert.equal(actual.exitCode, 2, JSON.stringify(value));
    assert.equal(actual.stdout, '');
    assert.equal(actual.acquired, 0);
  }
});

test('non-breaking-space operands retain safe-integer bounds and charged work', () => {
  const budget = new CsvBudget({}, new AbortController().signal);
  let work: number;
  const value = '\u00a0'.repeat(64) + '0' + '\u00a0'.repeat(64);
  try {
    assert.equal(parseCsvcutArguments(['-K', value], budget).dialect?.skipLines, 0);
    work = budget.accounting.work;
    for (const sign of ['', '-']) {
      assert.equal(parseCsvcutArguments(['-K', `\u00a0${sign}9007199254740991\u00a0`], budget).dialect?.skipLines,
        sign ? Number.MIN_SAFE_INTEGER : Number.MAX_SAFE_INTEGER);
      assert.throws(() => parseCsvcutArguments(['-K', `\u00a0${sign}9007199254740992\u00a0`], budget), /Integer exceeds supported range/);
    }
  } finally { budget.dispose(); }
  const limited = new CsvBudget({ work: work - 1 }, new AbortController().signal);
  try {
    assert.throws(() => parseCsvcutArguments(['-K', value], limited), /work limit exceeded/);
  } finally { limited.dispose(); }
});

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

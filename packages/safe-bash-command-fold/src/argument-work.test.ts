import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCommandArguments, type CommandContext } from 'safe-bash-contracts/command';
import { Session, settings } from 'safe-bash-text-stream-engine/stream-inspection/shared';
import { createFoldCommand } from './family.js';
import { parseFoldArguments } from './arguments.js';

function fixture(args: readonly string[], input = '') {
  const carrier = createCommandArguments(args);
  const stdout: number[] = [], stderr: number[] = [];
  let pulls = 0;
  const context = {
    command: 'fold', args: carrier.args, argumentValues: carrier, cwd: '/', env: {},
    signal: new AbortController().signal,
    stdin: (async function* () { pulls++; if (input) yield new TextEncoder().encode(input); })(),
    stdout: { async write(bytes: Uint8Array) { stdout.push(...bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr.push(...bytes); } },
  } as unknown as CommandContext;
  return { context, stdout, stderr, pulls: () => pulls };
}

for (const digits of [1, 64, 129]) {
  test(`family admits work before scanning a ${digits}-digit width`, async t => {
    const width = '0'.repeat(digits - 1) + '1';
    const option = '-w' + width;
    let scans = 0, decimals = 0, parsing = false;
    const originalStep = Session.prototype.step;
    t.mock.method(Session.prototype, 'step', function (this: Session, count?: number) {
      parsing = true;
      return originalStep.call(this, count);
    });
    const codePointAt = String.prototype.codePointAt;
    const charCodeAt = String.prototype.charCodeAt;
    t.mock.method(String.prototype, 'codePointAt', function (this: string, index: number) {
      if (this === option) scans++;
      return codePointAt.call(this, index);
    });
    t.mock.method(String.prototype, 'charCodeAt', function (this: string, index: number) {
      if (parsing && this === width) decimals++;
      return charCodeAt.call(this, index);
    });
    const f = fixture([option]);
    assert.equal((await createFoldCommand(settings({ limits: { maxSteps: 2 } })).execute(f.context)).exitCode, 1);
    assert.ok(scans < option.length, `scanned ${scans} argument characters`);
    assert.equal(decimals, 0);
    assert.equal(f.pulls(), 0);
    assert.deepEqual(f.stdout, []);
  });

  test(`family preserves a ${digits}-digit width with sufficient work`, async () => {
    const args = ['-w' + '0'.repeat(digits - 1) + '1'];
    assert.equal(parseFoldArguments(args, { work: 1024 }).width, 1);
    const f = fixture(args, 'ab');
    assert.equal((await createFoldCommand(settings({ limits: { maxSteps: 1024 } })).execute(f.context)).exitCode, 0);
    assert.deepEqual(f.stdout, [...new TextEncoder().encode('a\nb')]);
    assert.deepEqual(f.stderr, []);
  });
}

test('family charges decimal parsing before exhausting the width', async t => {
  const width = '0'.repeat(128) + '1';
  let decimals = 0;
  const charCodeAt = String.prototype.charCodeAt;
  t.mock.method(String.prototype, 'charCodeAt', function (this: string, index: number) {
    if (this === width) decimals++;
    return charCodeAt.call(this, index);
  });
  const f = fixture(['-w' + width]);
  assert.equal((await createFoldCommand(settings({ limits: { maxSteps: width.length + 8 } })).execute(f.context)).exitCode, 1);
  assert.ok(decimals > 0 && decimals < width.length, `parsed ${decimals} digits`);
  assert.equal(f.pulls(), 0);
});

test('family rejects argument bytes before width parsing or input', async t => {
  const width = '0'.repeat(128) + '1';
  let decimals = 0;
  const charCodeAt = String.prototype.charCodeAt;
  t.mock.method(String.prototype, 'charCodeAt', function (this: string, index: number) {
    if (this === width) decimals++;
    return charCodeAt.call(this, index);
  });
  const f = fixture(['-w' + width]);
  assert.equal((await createFoldCommand(settings({ limits: { maxArgumentBytes: 2 } })).execute(f.context)).exitCode, 1);
  assert.equal(decimals, 0);
  assert.equal(f.pulls(), 0);
});

test('family argument parsing observes host cancellation at the session quantum', async t => {
  const controller = new AbortController();
  const reason = new Error('cancel argument parsing');
  const option = '-w' + '0'.repeat(16384) + '1';
  let scans = 0;
  const codePointAt = String.prototype.codePointAt;
  t.mock.method(String.prototype, 'codePointAt', function (this: string, index: number) {
    if (this === option) scans++;
    return codePointAt.call(this, index);
  });
  const f = fixture([option]);
  const timer = setTimeout(() => controller.abort(reason), 0);
  try {
    await assert.rejects(Promise.resolve(createFoldCommand(settings({})).execute({ ...f.context, signal: controller.signal })), error => error === reason);
    assert.ok(scans > 0 && scans < option.length, `scanned ${scans} argument characters`);
    assert.equal(f.pulls(), 0);
  } finally { clearTimeout(timer); }
});


test('synchronous parsing charges decimal work and preserves uint64 clamping', () => {
  const width = '0'.repeat(128) + '1';
  assert.throws(() => parseFoldArguments(['-w' + width], { work: width.length + 8 }), /work limit/i);
  assert.equal(parseFoldArguments(['--width=18446744073709551606'], { work: 128 }).width, Number.MAX_SAFE_INTEGER);
  assert.throws(() => parseFoldArguments(['--width=18446744073709551607'], { work: 128 }), /Numerical result out of range/);
});

test('family decimal parsing observes host cancellation before finishing the width', async t => {
  const controller = new AbortController();
  const reason = new Error('cancel decimal parsing');
  const width = '0'.repeat(16384) + '1';
  let decimals = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const charCodeAt = String.prototype.charCodeAt;
  t.mock.method(String.prototype, 'charCodeAt', function (this: string, index: number) {
    if (this === width && ++decimals === 1) timer = setTimeout(() => controller.abort(reason), 0);
    return charCodeAt.call(this, index);
  });
  const f = fixture(['-w' + width]);
  try {
    await assert.rejects(Promise.resolve(createFoldCommand(settings({})).execute({ ...f.context, signal: controller.signal })), error => error === reason);
    assert.ok(decimals > 0 && decimals < width.length, `parsed ${decimals} digits`);
    assert.equal(f.pulls(), 0);
  } finally { clearTimeout(timer); }
});

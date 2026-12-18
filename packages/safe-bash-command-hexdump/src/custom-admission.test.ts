import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { toByteSource } from 'safe-bash-contracts';
import { enableColors, formatCustom, parseCustom } from './custom.js';
import { Budget, settings, type HexdumpLimits } from './internal.js';

function budget(limits: Partial<HexdumpLimits> = {}): Budget {
  const signal = new AbortController().signal;
  return new Budget({
    command: 'hexdump', args: [], cwd: '/', env: {}, fs: createMemoryFuseFileSystem(),
    stdin: toByteSource(''), stdout: { async write() {} }, stderr: { async write() {} }, signal,
  }, settings({ limits }), signal, signal, { closed: false });
}

for (const [conversion, input, expected] of [
  ['%s', new Uint8Array(32).fill(65), 'A'.repeat(32)],
  ['%s', Uint8Array.of(65, 66, 0, 67), 'AB'],
  ['%.2s', Uint8Array.of(65, 66, 67, 68), 'AB'],
  ['%.4s', Uint8Array.of(65, 66, 0, 67), 'AB'],
] as const) {
  for (const prefix of ['', '"12345678" ']) test(`admits ${prefix}${conversion} before raw allocation`, async t => {
    const format = parseCustom(`${prefix}1/${input.length} "${conversion}"`, budget());
    const limited = budget({ maxOutputBytes: prefix ? 9 : 1 });
    const raw = t.mock.method(String, 'fromCharCode');
    await assert.rejects(formatCustom(format, input, input.length, 0, false, limited), /output bytes limit/);
    assert.equal(raw.mock.callCount(), 0);
    const admitted = budget({ maxOutputBytes: (prefix ? 8 : 0) + expected.length });
    assert.equal(await formatCustom(format, input, input.length, 0, false, admitted), (prefix ? '12345678' : '') + expected);
  });
}

for (const conversion of ['%8x', '%-8x', '%.8x', '%8s', '%-8s', '%8c', '%8_c', '%8_u', '%8f', '%.8f']) {
  test(`admits cumulative ${conversion} before padding`, async t => {
    const input = new Uint8Array(8).fill(65);
    const size = conversion.endsWith('f') ? 8 : 1;
    const format = parseCustom(`"12345678" 1/${size} "${conversion}"`, budget());
    const start = t.mock.method(String.prototype, 'padStart');
    const end = t.mock.method(String.prototype, 'padEnd');
    await assert.rejects(formatCustom(format, input, input.length, 0, false, budget({ maxOutputBytes: 10 })), /output bytes limit/);
    assert.equal(start.mock.callCount(), 0);
    assert.equal(end.mock.callCount(), 0);
  });
}

for (const [source, maxOutputBytes, emitted, colors] of [
  ['1/1 "12345678%8x"', 10, 0, false],
  ['1/1 "%8x"', 10, 3, false],
  ['1/1 "%8x_L[red]"', 16, 0, true],
] as const) test(`admits field prefix, emitted output and color bytes: ${source}`, async t => {
  const format = parseCustom(source, budget());
  if (colors) enableColors(format, budget());
  const limited = budget({ maxOutputBytes });
  limited.emitted(emitted, false);
  const padding = t.mock.method(String.prototype, 'padStart');
  await assert.rejects(formatCustom(format, Uint8Array.of(65), 1, 0, false, limited), /output bytes limit/);
  assert.equal(padding.mock.callCount(), 0);
});

test('denied cumulative conversion releases partial output and includes live input', async t => {
  const format = parseCustom('"12345678" 1/1 "%8x"', budget());
  const limited = budget({ maxBufferedBytes: 200 });
  limited.retain(100);
  const padding = t.mock.method(String.prototype, 'padStart');
  await assert.rejects(formatCustom(format, Uint8Array.of(65), 1, 0, false, limited), /buffered bytes limit/);
  assert.equal(padding.mock.callCount(), 0);
  assert.doesNotThrow(() => limited.retain(100));
});

test('admitted fields include exact padding, prefixes, color bytes and emitted output', async () => {
  const colored = parseCustom('"12345678" 1/1 "[%#8x_L[red]]"', budget());
  enableColors(colored, budget());
  const expected = '12345678\x1b[31m[    0x41\x1b[0m]';
  const limited = budget({ maxOutputBytes: expected.length + 3 });
  limited.emitted(3, false);
  assert.equal(await formatCustom(colored, Uint8Array.of(65), 1, 0, false, limited), expected);
});

for (const limits of [{ maxOutputBytes: 10 }, { maxWork: 9 }]) test(`conversion failure releases retained output: ${JSON.stringify(limits)}`, async () => {
  const format = parseCustom('"12345678" 1/1 "%.8x"', budget());
  const limited = budget({ maxBufferedBytes: 1000, ...limits });
  limited.retain(100);
  await assert.rejects(formatCustom(format, Uint8Array.of(65), 1, 0, false, limited), /limit exceeded/);
  assert.doesNotThrow(() => limited.retain(900));
});

test('admits nonprintable character labels before octal padding', async t => {
  const format = parseCustom('"12345678" 1/1 "%_c"', budget());
  const padding = t.mock.method(String.prototype, 'padStart');
  await assert.rejects(formatCustom(format, Uint8Array.of(128), 1, 0, false, budget({ maxOutputBytes: 10 })), /output bytes limit/);
  assert.equal(padding.mock.callCount(), 0);
});

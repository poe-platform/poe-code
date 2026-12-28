import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileEre, compileEreBytes } from './ere/syntax.js';
import { createEreSpanMatcher, matchEre, matchEreBytes, prepareUtf8EreSubject } from './ere/matcher.js';
import { EreLedger } from './ere/limits.js';

const bytes = (value: string): Uint8Array => new TextEncoder().encode(value);
const ledger = (): EreLedger => new EreLedger({ maxExpansionBytes: 10000, maxExpansionFields: 100 });

test('byte ERE internal noncapturing groups preserve anchors and backreference numbers', async () => {
  const pattern = bytes('^(?:(é)\\1|x)$');
  await assert.rejects(compileEreBytes(pattern, ledger()), /extended group syntax/);
  const work = ledger();
  const program = await compileEreBytes(pattern, work, undefined, false, undefined, true);
  assert.deepEqual((await matchEreBytes(program, bytes('éé'), work)).values, [bytes('éé'), bytes('é')]);
  assert.equal((await matchEreBytes(program, bytes('x'), work)).matched, true);
  for (const subject of ['é', 'ééx', 'xx']) assert.equal((await matchEreBytes(program, bytes(subject), work)).matched, false);
  await assert.rejects(compileEreBytes(pattern, ledger()), /extended group syntax/);
});

for (const unicode of [false, true]) test(`byte ERE captures retain raw bytes and locale character rules: ${unicode}`, async () => {
  for (const [pattern, subject, expected] of [
    [bytes('(a)(b)'), bytes('zab'), [[97, 98], [97], [98]]],
    [new Uint8Array([40, 255, 41]), new Uint8Array([97, 255, 98]), [[255], [255]]],
    [bytes('(.)'), new Uint8Array([255]), unicode ? [] : [[255], [255]]],
    [new Uint8Array([91, 255, 93]), new Uint8Array([255]), unicode ? [] : [[255]]],
    [bytes('[^a]'), new Uint8Array([255]), unicode ? [] : [[255]]],
    [bytes('a.*b'), new Uint8Array([97, 255, 98]), unicode ? [] : [[97, 255, 98]]],
    [bytes('^(.)$'), bytes('é'), unicode ? [[195, 169], [195, 169]] : []],
    [bytes('^(.)(.)$'), bytes('é'), unicode ? [] : [[195, 169], [195], [169]]],
    [bytes('(a|ab)'), bytes('zab'), [[97, 98], [97, 98]]],
    [bytes('(a)?(b)'), bytes('b'), [[98], [], [98]]],
  ] as const) {
    const work = ledger(), program = await compileEreBytes(pattern, work, undefined, false, { ranges: true, classes: true, unicode });
    const result = await matchEreBytes(program, subject, work);
    assert.deepEqual(result.values.map(value => [...value]), expected, JSON.stringify([...pattern]));
    if (result.matched) assert.deepEqual(result.captures.map(span => span ? [...subject.subarray(span.start, span.end)] : []), expected);
  }
});

test('byte ERE keeps quoted punctuation, multibyte captures and exact ownership', async () => {
  const work = ledger(), pattern = bytes('.'), subject = bytes('é.x');
  const pending = compileEreBytes([{ bytes: bytes('('), literal: false }, { bytes: pattern, literal: true }, { bytes: bytes(')'), literal: false }], work, undefined, false, { ranges: true, classes: true, unicode: true });
  pattern[0] = 42;
  const program = await pending, matched = matchEreBytes(program, subject, work);
  subject.fill(0);
  const result = await matched;
  assert.equal(result.matched, true); assert.deepEqual(result.captures, [{ start: 2, end: 3 }, { start: 2, end: 3 }]);
  assert.deepEqual(result.values.map(value => [...value]), [[46], [46]]);
});

test('byte ERE recognizes extended libc UTF-8 without conflating real Unicode or malformed input', async () => {
  for (const code of [[244, 144, 128, 128], [248, 136, 128, 128, 128], [252, 132, 128, 128, 128, 128]]) {
    const work = ledger(), subject = new Uint8Array(code);
    const program = await compileEreBytes(bytes('^(.)$'), work, undefined, false, { ranges: true, classes: true, unicode: true });
    const result = await matchEreBytes(program, subject, work);
    assert.deepEqual(result.values.map(value => [...value]), [code, code]);
    const literal = await compileEreBytes(subject, work, undefined, false, { ranges: true, classes: true, unicode: true });
    assert.equal((await matchEreBytes(literal, bytes('𐀀'), work)).matched, false);
    assert.deepEqual((await matchEreBytes(literal, subject, work)).values.map(value => [...value]), [code]);
  }
});

test('byte capture quotas count retained octets and cancellation remains sticky', async () => {
  const work = new EreLedger({ maxExpansionBytes: 2, maxExpansionFields: 10 });
  const program = await compileEreBytes(new Uint8Array([40, 255, 41]), work, undefined, false, { ranges: true, classes: true, unicode: true });
  assert.equal((await matchEreBytes(program, new Uint8Array([255]), work)).matched, true);
  assert.equal(work.usage.captureBytes, 2);
  await assert.rejects(matchEreBytes(program, new Uint8Array([255]), work), /captureBytes/);
  const stopped = ledger(), controller = new AbortController(), reason = new Error('cancel byte matching');
  controller.abort(reason);
  await assert.rejects(compileEreBytes(bytes('a'), stopped, controller.signal), error => error === reason);
});

test('byte ERE syntax reports original byte offsets and rejects NUL input', async () => {
  const profile = { ranges: true, classes: true, unicode: true };
  for (const [pattern, offset] of [['é(', 2], ['𐀀[', 4], ['é\\', 2]] as const) {
    await assert.rejects(compileEreBytes(bytes(pattern), ledger(), undefined, false, profile), (error: unknown) => {
      assert.equal((error as { offset: number }).offset, offset); return true;
    });
  }
  await assert.rejects(compileEreBytes(new Uint8Array([97, 0, 98]), ledger()), /NUL/);
  const work = ledger(), program = await compileEreBytes(bytes('.'), work);
  await assert.rejects(matchEreBytes(program, new Uint8Array([0]), work), /NUL/);
});

test('byte ERE owns its locale choice before compilation yields', async () => {
  const work = ledger(), profile = { ranges: true, classes: true, unicode: true };
  const pending = compileEreBytes(bytes('^(.)$'), work, undefined, false, profile);
  profile.unicode = false;
  assert.deepEqual((await matchEreBytes(await pending, bytes('é'), work)).values.map(value => [...value]), [[195, 169], [195, 169]]);
});

for (const resource of ['patternBytes', 'work', 'allocationUnits'] as const) test(`byte compilation enforces ${resource}`, async () => {
  const work = new EreLedger({ maxExpansionBytes: 10000, maxExpansionFields: 100 }, { [resource]: 2 });
  await assert.rejects(compileEreBytes(bytes('(é)'), work), new RegExp(resource));
});
for (const resource of ['subjectBytes', 'work', 'states', 'allocationUnits', 'captureSlots'] as const) test(`byte matching enforces ${resource}`, async () => {
  const baseline = ledger(); await compileEreBytes(bytes('(a|aa)+b'), baseline);
  const work = new EreLedger({ maxExpansionBytes: 10000, maxExpansionFields: 100 }, { [resource]: baseline.usage[resource] + 1 });
  const program = await compileEreBytes(bytes('(a|aa)+b'), work);
  await assert.rejects(matchEreBytes(program, bytes('aaaaab'), work), new RegExp(resource));
});

test('byte matching observes cancellation during decoding and traversal', async () => {
  for (const allowedChecks of [80, 1000]) {
    const work = ledger(), program = await compileEreBytes(bytes('(a|aa)+b'), work);
    const reason = new Error('cancel active byte match'); let checks = 0;
    const signal = { get aborted() { return ++checks >= allowedChecks; }, reason } as AbortSignal;
    await assert.rejects(matchEreBytes(program, bytes('a'.repeat(20)), work, signal), error => error === reason);
  }
});

test('nested nullable backreferences never publish incomplete native capture ranges', async () => {
  // GNU Bash 5.2/glibc 2.39 aborts on these subjects after regexec returns
  // a capture whose start is zero and end is -1. The byte API fails closed.
  for (const pattern of ['((a*)*)*\\1', '((a*)*)+\\1', '((a*)*){1,3}\\1']) {
    for (const subject of ['aa', 'aaa']) {
      const work = ledger(), compiled = await compileEreBytes(bytes(pattern), work);
      assert.equal((await matchEreBytes(compiled, bytes(subject), work)).matched, false);
    }
  }
});

test('byte backreference recovery accounts for work, allocation and cancellation after matching', async () => {
  const profile = { ranges: true, classes: true, unicode: true };
  const baseline = ledger(), program = await compileEreBytes(bytes('(a|aa)+\\1'), baseline, undefined, false, profile);
  const result = await matchEreBytes(program, bytes('aaaa'), baseline);
  assert.deepEqual(result.values.map(value => [...value]), [[97, 97, 97, 97], [97]]);
  for (const resource of ['work', 'allocationUnits', 'states'] as const) {
    const limited = new EreLedger({ maxExpansionBytes: 10000, maxExpansionFields: 100 }, { [resource]: baseline.usage[resource] - 1 });
    const compiled = await compileEreBytes(bytes('(a|aa)+\\1'), limited, undefined, false, profile);
    await assert.rejects(matchEreBytes(compiled, bytes('aaaa'), limited), new RegExp(resource));
  }
  const work = ledger(), compiled = await compileEreBytes(bytes('(a|aa)+\\1'), work, undefined, false, profile);
  let checks = 0; const reason = new Error('cancel register publication');
  const probe = { get aborted() { checks++; return false; }, reason } as AbortSignal;
  await matchEreBytes(compiled, bytes('aaaa'), work, probe);
  let repeated = 0;
  const stopped = ledger(), next = await compileEreBytes(bytes('(a|aa)+\\1'), stopped, undefined, false, profile);
  const signal = { get aborted() { return ++repeated >= checks - 5; }, reason } as AbortSignal;
  await assert.rejects(matchEreBytes(next, bytes('aaaa'), stopped, signal), error => error === reason);
});


test('byte ERE programs and string programs cannot use each other’s capture APIs', async () => {
  const work = ledger(), program = await compileEreBytes(bytes('(a)'), work);
  await assert.rejects(matchEre(program, 'a', work), /byte ERE/);
  await assert.rejects(createEreSpanMatcher(program, 'a', work), /byte ERE/);
  const prepare = await prepareUtf8EreSubject(bytes('a'), work);
  assert.throws(() => prepare(program), /byte ERE/);
  await assert.rejects(matchEreBytes(await compileEre('(a)', work), bytes('a'), work), /byte ERE/);
  await assert.rejects(matchEreBytes(program, bytes('a'), ledger()), /ledger/);
});

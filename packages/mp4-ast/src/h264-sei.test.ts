import assert from 'node:assert/strict';
import { it } from 'node:test';
import { escapeRbsp } from './binary.js';
import { h264UnregisteredSei, h264UnregisteredSeiSteps } from './h264-sei.js';
import { consumeMp4SampleSteps } from './mp4-sample-source.js';
import { MediaBudgetTracker } from './types.js';

const sideData = { side_data_type: 'H.26[45] User Data Unregistered SEI message' };
function nal(payload: number[], lengthSize = 4, type = 6): Uint8Array {
  const rbsp = escapeRbsp(Uint8Array.from(payload));
  const length = rbsp.length + 1;
  return Uint8Array.from([
    ...Array.from({ length: lengthSize }, (_, i) => Math.floor(length / 256 ** (lengthSize - i - 1)) & 255), type, ...rbsp
  ]);
}

for (const lengthSize of [1, 2, 3, 4]) {
  it(`reads multiple SEI messages with ${lengthSize}-byte NAL lengths and escaped UUIDs`, () => {
    const bytes = nal([1, 1, 0, 5, 16, ...new Array<number>(16).fill(0), 5, 17, ...new Array<number>(17).fill(0), 128], lengthSize);
    assert.deepEqual(h264UnregisteredSei(bytes, lengthSize, new MediaBudgetTracker()), [sideData, sideData]);
  });
}

it('reads extended payload types and sizes without treating other NALs as SEI', () => {
  const data = Uint8Array.from([
    ...nal([5, 16, ...new Array<number>(16).fill(0)], 4, 5),
    ...nal([255, 5, 1, 0, 5, 255, 1, ...new Array<number>(256).fill(0), 128])
  ]);
  assert.deepEqual(h264UnregisteredSei(data, 4, new MediaBudgetTracker()), [sideData]);
});

for (const [name, bytes] of [
  ['short UUID', nal([5, 15, ...new Array<number>(15).fill(0), 128])],
  ['truncated payload', nal([5, 16, 1, 2, 3])],
  ['truncated escaped payload', nal([5, 16, ...new Array<number>(13).fill(0)])],
  ['truncated payload type', nal([255])],
  ['truncated payload size', nal([5, 255])],
  ['truncated NAL', Uint8Array.from([0, 0, 1, 0, 6, 5, 16])],
  ['empty NAL', Uint8Array.from([0, 0, 0, 0, 6])]
] as const) {
  it(`ignores ${name}`, () => assert.deepEqual(h264UnregisteredSei(bytes, 4, new MediaBudgetTracker()), []));
}

it('charges side data to the memory budget and checks CPU while scanning long SEI', () => {
  const bytes = nal([5, 16, ...new Array<number>(16).fill(0), 128]);
  assert.throws(() => h264UnregisteredSei(bytes, 4, new MediaBudgetTracker({ maxMemoryBytes: 0 })), /maxMemoryBytes/);
  class ExpiredBudget extends MediaBudgetTracker {
    checks = 0;
    override checkCpu() { if (++this.checks > 1) throw new Error('expired'); }
  }
  assert.throws(() => h264UnregisteredSei(nal(new Array<number>(2048).fill(255)), 4, new ExpiredBudget()), /expired/);
});

it('streams SEI across bounded pages with short reads and releases pages on cancellation', async () => {
  const size = 32768;
  const bytes = nal([5, ...new Array<number>(Math.floor(size / 255)).fill(255), size % 255,
    ...new Array<number>(size).fill(42), 128]);
  for (const cancel of [false, true]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 17000 });
    const controller = new AbortController();
    let reads = 0;
    const source = { size: bytes.length, async read(offset: number, length: number) {
      assert.ok(length <= 16384);
      if (cancel && ++reads === 2) controller.abort(new Error('cancelled SEI'));
      return bytes.subarray(offset, offset + Math.min(length, 101));
    } };
    const steps = consumeMp4SampleSteps(source, h264UnregisteredSeiSteps({
      payloadOffset: 0, payloadSize: bytes.length
    }, 4, budget), { budget, signal: controller.signal });
    if (cancel) await assert.rejects(steps.next(), /cancelled SEI/);
    else assert.deepEqual(await steps.next(), { done: true, value: [sideData] });
    assert.equal(budget.getStats().currentMemoryBytes, cancel ? 0 : 64);
  }
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { WASI, wasi as defs } from '@bjorn3/browser_wasi_shim';
import { defaultPythonWorkerSource } from './default-worker.js';

function fixture() {
  const wasi = new WASI([], [], []);
  const memory = new WebAssembly.Memory({ initial: 1 });
  wasi.inst = { exports: { memory } } as typeof wasi.inst;
  const view = new DataView(memory.buffer);
  let now = 1000;
  const waits: number[] = [];
  const control = new Int32Array(new SharedArrayBuffer(12));
  const atomics = {
    load: Atomics.load,
    wait(_control: Int32Array, _index: number, _value: number, ms: number) { waits.push(ms); now += ms; },
  };
  const source = defaultPythonWorkerSource.slice(defaultPythonWorkerSource.indexOf('  // Clock-only waits'), defaultPythonWorkerSource.indexOf('  const pathString ='));
  new Function('wasi', 'defs', 'control', 'Atomics', 'performance', 'Date', source)(
    wasi, defs, control, atomics, { now: () => now }, { now: () => now },
  );
  view.setBigUint64(0, 123n, true);
  view.setUint8(8, defs.EVENTTYPE_CLOCK);
  view.setUint32(16, defs.CLOCKID_MONOTONIC, true);
  return { view, waits, control, poll: () => wasi.wasiImport.poll_oneoff!(0, 64, 1, 128) };
}

test('WASI clock waits decode absolute flags after precision and report one complete event', () => {
  const { view, waits, poll } = fixture();
  view.setBigUint64(24, 1002000000n, true);
  view.setUint16(40, defs.SUBCLOCKFLAGS_SUBSCRIPTION_CLOCK_ABSTIME, true);
  assert.equal(poll(), 0);
  assert.deepEqual(waits, [2]);
  assert.equal(view.getUint32(128, true), 1);
  assert.equal(view.getBigUint64(64, true), 123n);
  assert.equal(view.getUint16(72, true), 0);
  assert.equal(view.getUint8(74), defs.EVENTTYPE_CLOCK);
});

test('WASI relative clock waits ignore precision bits and expired absolute waits do not block', () => {
  const { view, waits, poll } = fixture();
  view.setBigUint64(24, 2000000n, true);
  view.setBigUint64(32, 1n << 32n, true);
  assert.equal(poll(), 0);
  assert.deepEqual(waits, [2]);
  view.setUint16(40, defs.SUBCLOCKFLAGS_SUBSCRIPTION_CLOCK_ABSTIME, true);
  assert.equal(poll(), 0);
  assert.deepEqual(waits, [2]);
});

test('WASI timer polling retains descriptor restrictions and observes worker cancellation', () => {
  const { view, waits, control, poll } = fixture();
  view.setUint8(8, defs.EVENTTYPE_FD_READ);
  assert.equal(poll(), defs.ERRNO_NOTSUP);
  assert.deepEqual(waits, []);
  view.setUint8(8, defs.EVENTTYPE_CLOCK);
  view.setBigUint64(24, 2000000n, true);
  Atomics.store(control, 2, 1);
  assert.throws(poll, /cancelled/);
  assert.deepEqual(waits, []);
});

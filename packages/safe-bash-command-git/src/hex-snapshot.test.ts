import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encode } from './hex.js';

for (const native of [true, false]) {
  test(`Git snapshots preserve bytes with ${native ? 'native' : 'portable'} hexadecimal encoding`, (t) => {
    let calls = 0;
    const original = Object.getOwnPropertyDescriptor(Uint8Array.prototype, 'toHex');
    Object.defineProperty(Uint8Array.prototype, 'toHex', {
      configurable: true,
      value: native ? function (this: Uint8Array) {
        calls++;
        if (original?.value) return original.value.call(this);
        return Buffer.from(this.buffer, this.byteOffset, this.byteLength).toString('hex');
      } : undefined,
    });
    t.after(() => {
      if (original) Object.defineProperty(Uint8Array.prototype, 'toHex', original);
      else Reflect.deleteProperty(Uint8Array.prototype, 'toHex');
    });
    for (const size of [0, 1, 2, 255, 256, 8191, 8192, 8193, 65536, 1048576]) {
      const backing = new Uint8Array(size + 12).fill(255);
      const bytes = backing.subarray(5, 5 + size);
      for (let i = 0; i < size; i++) bytes[i] = (i * 137) % 256;
      assert.equal(encode(bytes), Buffer.from(bytes).toString('hex'));
    }
    assert.equal(calls > 0, native, 'use the native encoder when available');
    const expired = { reason: 'encoding budget expired' };
    let checks = 0, live = 0;
    assert.throws(() => encode(new Uint8Array(3 * 8192), { reserve(bytes) {
      live += bytes;
      return () => { live -= bytes; };
    } }, () => { if (++checks === 3) throw expired; }), error => error === expired);
    assert.equal(checks, 3, 'encoding stops at the next chunk');
    assert.equal(live, 0, 'temporary encoding storage is released');
  });
}

import assert from "node:assert/strict";
import {createHash, createHmac} from "node:crypto";
import {test} from "node:test";
import {bytesToBase64, hmacSha256Sync, sha1Sync, sha256Sync} from "./crypto-ssh.js";

test("SSH Base64 preserves binary views across padding and transfer boundaries", () => {
  for (const length of [0, 1, 2, 3, 65535, 65536, 65537]) {
    const bytes = Uint8Array.from({length: length + 7}, (_, index) => index * 197).subarray(7);
    assert.equal(bytesToBase64(bytes), Buffer.from(bytes).toString("base64"));
  }
});

test("Git object and SSH fingerprint hashes match Node across block boundaries", () => {
  for (const input of ["", "π😀", ...[55, 56, 63, 64, 65, 65537].map(length =>
    Uint8Array.from({length: length + 7}, (_, i) => i * 197).subarray(7))]) {
    for (const [name, hash] of [["sha1", sha1Sync], ["sha256", sha256Sync]] as const)
      assert.deepEqual(hash(input), new Uint8Array(createHash(name).update(input).digest()));
    for (const key of ["", "κλειδί", new Uint8Array(131).fill(173)])
      assert.deepEqual(hmacSha256Sync(key, input), new Uint8Array(createHmac("sha256", key).update(input).digest()));
  }
});

test("large Git hashes and HMACs use bounded transfer storage", () => {
  const input = new Uint8Array(131073).fill(197);
  const NativeBytes = Uint8Array, NativeWords = Uint32Array;
  let peak = 0;
  globalThis.Uint8Array = new Proxy(NativeBytes, {construct(target, args) {
    const value = Reflect.construct(target, args) as Uint8Array;
    peak = Math.max(peak, value.byteLength);
    return value;
  }});
  globalThis.Uint32Array = new Proxy(NativeWords, {construct(target, args) {
    const value = Reflect.construct(target, args) as Uint32Array;
    peak = Math.max(peak, value.byteLength);
    return value;
  }});
  try {
    sha1Sync(input);
    sha256Sync(input);
    hmacSha256Sync(input, input);
    assert.ok(peak <= 65536, `Hash scratch allocation was ${peak} bytes`);
  } finally {
    globalThis.Uint8Array = NativeBytes;
    globalThis.Uint32Array = NativeWords;
  }
});

import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import test from "node:test";

test("hash exports and metadata stay cold until the first hash", async t => {
  let modules = 0, instances = 0;
  t.mock.method(WebAssembly, "Module", new Proxy(WebAssembly.Module, {
    construct(target, args) { modules++; return Reflect.construct(target, args); },
  }));
  t.mock.method(WebAssembly, "Instance", new Proxy(WebAssembly.Instance, {
    construct(target, args) { instances++; return Reflect.construct(target, args); },
  }));
  const {sha256} = await import("./sha256.js");
  const {createHasher} = await import("./index.js");
  const algorithms = ["md5", "sha1", "sha224", "sha256", "sha384", "sha512", "sha512/224", "sha512/256", "sm3", "blake2b", "sha3", "ripemd128", "ripemd160", "ripemd256", "ripemd320", "murmur3"] as const;
  const hashes = algorithms.map(algorithm => createHasher(algorithm));
  assert.deepEqual([sha256.outputLen, sha256.blockLen, sha256.canXOF], [32, 64, false]);
  assert.deepEqual([...sha256.oid], [6, 9, 96, 134, 72, 1, 101, 3, 4, 2, 1]);
  for (const hash of hashes) assert.ok(hash.outputLen > 0 && hash.blockLen > 0 && !hash.canXOF);
  assert.deepEqual({modules, instances}, {modules: 0, instances: 0});

  const encode = (text: string) => new TextEncoder().encode(text);
  for (const text of ["", "abc", "abc", "", "a".repeat(65537)]) {
    const actual = sha256(encode(text));
    assert.ok(actual instanceof Uint8Array);
    assert.equal(Buffer.from(actual).toString("hex"), createHash("sha256").update(text).digest("hex"));
  }
  const first = sha256.create().update(encode("a"));
  const second = sha256.create().update(encode("ab"));
  const copy = first.clone();
  try {
    assert.equal(Buffer.from(first.update(encode("bc")).digest()).toString("hex"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    assert.equal(Buffer.from(sha256(encode(""))).toString("hex"), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    assert.deepEqual(second.update(encode("c")).digest(), copy.update(encode("bc")).digest());
  } finally { first.destroy(); second.destroy(); copy.destroy(); }
  for (const hash of hashes) {
    const state = hash.create();
    try { assert.deepEqual([hash.outputLen, hash.blockLen], [state.outputLen, state.blockLen]); }
    finally { state.destroy(); }
  }
  assert.deepEqual({modules, instances}, {modules: 1, instances: 1});
});

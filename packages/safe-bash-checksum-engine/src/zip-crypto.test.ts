import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import test from "node:test";
import {RustZipCrypto} from "./zip-crypto.js";

test("Rust ZipCrypto matches independent native encryption and decryption", () => {
  const vectors = readFileSync(new URL("../tests/fixtures/zip-crypto.txt", import.meta.url), "utf8");
  for (const line of vectors.trim().split("\n").filter(line => !line.startsWith("#"))) {
    const [password, plain, encrypted] = line.split(" ").map(value => Buffer.from(value, "hex"));
    for (const decode of [false, true]) for (const size of [1, 7, 65536]) {
      const cipher = new RustZipCrypto();
      const input = decode ? encrypted! : plain!, original = Buffer.from(input);
      const chunks: Uint8Array[] = [];
      try {
        for (let offset = 0; offset < password!.length; offset += size) cipher.updateKey(password!.subarray(offset, offset + size));
        for (let offset = 0; offset < input.length; offset += size) chunks.push(cipher.transform(input.subarray(offset, offset + size), decode));
        assert.deepEqual(Buffer.concat(chunks), decode ? plain : encrypted);
        assert.deepEqual(input, original);
      } finally { cipher.destroy(); }
      cipher.destroy();
      assert.throws(() => cipher.transform(new Uint8Array(), decode), /destroyed/);
      assert.throws(() => cipher.updateKey(password!), /destroyed/);
    }
  }
});

test("Rust ZipCrypto preserves the native ciphertext across the WASM transfer boundary", () => {
  const input = Buffer.concat([Buffer.from("mxQF01U5hdCPgGmF", "base64"), Uint8Array.from({length: 150000}, (_, index) => index % 256)]);
  for (const size of [65535, 65536, 65537, input.length]) {
    const cipher = new RustZipCrypto();
    const hash = createHash("sha256");
    try {
      cipher.updateKey(new TextEncoder().encode("tiger"));
      for (let offset = 0; offset < input.length; offset += size) hash.update(cipher.transform(input.subarray(offset, offset + size), false));
      assert.equal(hash.digest("hex"), "9dd249b65bf7c2e1c859a22fd885dfa4a86b2b725bbfe1b36306f6d44a5dadb5");
    } finally { cipher.destroy(); }
  }
});

test("Rust ZipCrypto accepts password chunks beyond the WASM transfer window", () => {
  const password = Uint8Array.from({length: 131073}, (_, index) => index * 197 + 11);
  const original = new Uint8Array(password), input = new Uint8Array(257).fill(37);
  const whole = new RustZipCrypto(), streamed = new RustZipCrypto();
  try {
    whole.updateKey(password);
    for (let offset = 0; offset < password.length; offset += 127) streamed.updateKey(password.subarray(offset, offset + 127));
    assert.deepEqual(whole.transform(input, false), streamed.transform(input, false));
    assert.deepEqual(password, original);
  } finally { whole.destroy(); streamed.destroy(); }
});

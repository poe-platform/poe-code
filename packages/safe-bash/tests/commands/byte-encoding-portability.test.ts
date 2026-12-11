import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { encodeBytes, decodeBytes, byteLength, concatBytes, compareByteArrays, writeEncodedBytes, indexOfBytes } from "../../src/byte-encoding.js";

test("portable byte operations match Node encodings and ownership", () => {
  const cases = ["", "hello é😀", "\ud800", "abc", "a\0b"];
  for (const encoding of ["utf8", "latin1", "ascii", "utf16le", "hex", "base64", "base64url"] as const) {
    for (const text of cases) {
      assert.deepEqual(Array.from(encodeBytes(text, encoding)), Array.from(Buffer.from(text, encoding)), `${encoding}: ${text}`);
      assert.equal(byteLength(text, encoding), Buffer.byteLength(text, encoding));
    }
    const bytes = Uint8Array.from({ length: 256 }, (_, index) => index);
    assert.equal(decodeBytes(bytes, encoding), Buffer.from(bytes).toString(encoding));
  }
  const data = Uint8Array.of(1, 2, 3);
  const copy = encodeBytes(data);
  copy[0] = 9;
  assert.equal(data[0], 1);
  assert.deepEqual(concatBytes([data, copy], 4), Uint8Array.of(1, 2, 3, 9));
  assert.deepEqual(concatBytes([new Uint8Array(), data]), data);
  assert.equal(compareByteArrays(data, copy), -8);
  assert.equal(indexOfBytes(data, Uint8Array.of(2, 3)), 1);
  assert.equal(indexOfBytes(data, Uint8Array.of(2, 3), 2), -1);
  const output = new Uint8Array(3);
  assert.equal(writeEncodedBytes(output, "é😀", 0, "utf8"), 2);
  assert.deepEqual(output, Uint8Array.of(195, 169, 0));
});

test("base64 decoding preserves UTF-16 low-byte parsing", () => {
  // Node 26 changed its Unicode handling; retain the public raw-byte contract.
  for (const [text, expected] of [["YŁ==", [96]], ["Y😀Q==", []]] as const) {
    for (const encoding of ["base64", "base64url"] as const) {
      assert.deepEqual(Array.from(encodeBytes(text, encoding)), expected);
    }
  }
});

test("hex decoding preserves UTF-16 low-byte parsing", () => {
  for (const [text, expected] of [["İf", [15]], ["Łf", [175]], ["fİ", [240]], ["fŁ", [250]], ["\ud830f", [15]]] as const) {
    assert.deepEqual(Array.from(encodeBytes(text, "hex")), expected, text);
  }
});

test("synchronous date formatting works without the global Buffer", async () => {
  const { evalSyncDate } = await import("../../src/commands/time-env/date.js");
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "Buffer")!;
  Reflect.deleteProperty(globalThis, "Buffer");
  try { assert.equal(evalSyncDate(["-u", "-d", "2020-01-01", "+%Y é"], undefined), "2020 é\n"); }
  finally { Object.defineProperty(globalThis, "Buffer", descriptor); }
});

test("stat rendering works without the global Buffer", async () => {
  const { createStatCommand } = await import("../../src/commands/metadata/stat.js");
  const { toByteSource } = await import("../../src/contracts/index.js");
  const { createMemoryFuseFileSystem } = await import("@poe-code/safe-fs/core");
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/é", encodeBytes("abc"));
  const command = createStatCommand();
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "Buffer")!;
  Reflect.deleteProperty(globalThis, "Buffer");
  try {
    for (const [args, expected] of [
      [["-c", "%n:%s", "/é"], "/é:3\n"],
      [["--printf=%n:%s", "/é"], "/é:3"],
    ] as const) {
      let output = "";
      const result = await command.execute({
        command: "stat", args, fs: fs, cwd: "/", env: {}, stdin: toByteSource(""),
        signal: new AbortController().signal,
        stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
      });
      assert.equal(result.exitCode, 0);
      assert.equal(output, expected);
    }
  } finally { Object.defineProperty(globalThis, "Buffer", descriptor); }
});

test("UTF-8 writes preserve whole characters for case-insensitive encoding names", () => {
  for (const encoding of ["utf8", "UTF8", "UTF-8"]) {
    const expected = Buffer.alloc(1);
    const count = expected.write("é", 0, encoding as BufferEncoding);
    const actual = new Uint8Array(1);
    assert.equal(writeEncodedBytes(actual, "é", 0, encoding), count, encoding);
    assert.deepEqual(actual, new Uint8Array(expected));
  }
});

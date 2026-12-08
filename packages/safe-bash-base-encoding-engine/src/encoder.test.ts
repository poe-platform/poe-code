import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFileSystem} from "@poe-code/safe-fs";
import {createBaseCommand, evalSyncBase32} from "./base.js";

for (const [encoding, expected] of [
  ["base64", "AAH+/w=="], ["base64url", "AAH-_w=="],
  ["base32", "AAA757Y="], ["base32hex", "000VTVO="],
  ["base16", "0001FEFF"], ["base2msbf", "00000000000000011111111011111111"],
  ["base2lsbf", "00000000100000000111111111111111"],
] as const) {
  test(`${encoding} keeps wrapping and padding across input boundaries`, async () => {
    for (const wrap of [0, 1, 3, 8, 76, 4294967297]) {
      let stdout = "";
      const result = await createBaseCommand("basenc", Infinity).execute({
        command: "basenc", args: [`--${encoding}`, `-w${wrap}`], cwd: "/", env: {}, fs: createMemoryFileSystem().fuse!,
        stdin: (async function* () {for (const byte of [0, 1, 254, 255]) yield Uint8Array.of(byte);})(),
        stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}}, stderr: {async write() {}},
        signal: new AbortController().signal,
      });
      const lines: string[] = [];
      if (wrap) for (let at = 0; at < expected.length; at += wrap) lines.push(expected.slice(at, at + wrap));
      assert.equal(result.exitCode, 0);
      assert.equal(stdout, wrap ? lines.join("\n") + "\n" : expected);
    }
  });
}

test("encoding publishes available symbols before input fails, without padding the failed stream", async () => {
  let stdout = "", stderr = "";
  const result = await createBaseCommand("base64", Infinity).execute({
    command: "base64", args: ["-w1"], cwd: "/", env: {}, fs: createMemoryFileSystem().fuse!,
    stdin: (async function* () {
      yield Uint8Array.of(102);
      assert.equal(stdout, "Z\n");
      throw new Error("source failed");
    })(),
    stdout: {async write(bytes) {await Promise.resolve(); stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    signal: new AbortController().signal,
  });
  assert.equal(result.exitCode, 1);
  assert.equal(stdout, "Z\n");
  assert.equal(stderr, "base64: internal error\n");
});

test("synchronous Base32 encoding keeps its input limit and handles expanded output", () => {
  const bytes = new Uint8Array(16384).fill(255);
  const encoded = "77777777".repeat(3276) + "777777Y=";
  assert.deepEqual(evalSyncBase32(bytes, ["-w1"]), new TextEncoder().encode([...encoded].join("\n") + "\n"));
  assert.equal(evalSyncBase32(new Uint8Array(16385), []), undefined);
  assert.deepEqual(evalSyncBase32(new Uint8Array(), []), new Uint8Array());
});

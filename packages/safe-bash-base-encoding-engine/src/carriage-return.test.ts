import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {toByteSource} from "safe-bash-contracts";
import {createBaseCommand} from "./base.js";

for (const [name, encoding, encoded, expected] of [
  ["base64", "", "QQ==", [65]], ["base32", "", "IE======", [65]],
  ["basenc", "base64", "QQ==", [65]], ["basenc", "base64url", "QQ==", [65]],
  ["basenc", "base32", "IE======", [65]], ["basenc", "base32hex", "84======", [65]],
  ["basenc", "base16", "41", [65]], ["basenc", "base2msbf", "01000001", [65]],
  ["basenc", "base2lsbf", "10000010", [65]], ["basenc", "z85", "00000", [0, 0, 0, 0]],
] as const) for (const [suffix, ignore, code] of [["\r", false, 1], ["\r", true, 0], ["\n", false, 0]] as const) {
  for (const split of [false, true]) test(`${name} ${encoding} decode ${JSON.stringify(suffix)} ignore=${ignore} split=${split}`, async () => {
    const input = encoded + suffix, bytes: number[] = [];
    let stderr = "";
    const result = await createBaseCommand(name, Infinity).execute({
      command: name, args: [...(encoding ? [`--${encoding}`] : []), ignore ? "-di" : "-d"],
      cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
      stdin: split ? (async function* () {for (const byte of new TextEncoder().encode(input)) yield Uint8Array.of(byte);})() : toByteSource(input),
      stdout: {async write(chunk) {bytes.push(...chunk);}},
      stderr: {async write(chunk) {stderr += new TextDecoder().decode(chunk);}},
    });
    assert.equal(result.exitCode, code, stderr);
    assert.deepEqual(bytes, expected);
    assert.equal(stderr, code ? `${name}: invalid input\n` : "");
  });
}

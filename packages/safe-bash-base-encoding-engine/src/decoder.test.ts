import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {createBaseCommand, evalSyncBase32} from "./base.js";

for (const [encoding, input, expected, valid] of [
  ["base64", "Zg", [102], true],
  ["base64", "Zg=", [102], false],
  ["base64", "Zh==", [102], false],
  ["base64", "Zg==Zg==", [102, 102], true],
  ["base64", "Zg\0=", [102], false],
  ["base64url", "_w==", [255], true],
  ["base32", "MY", [], false],
  ["base32", "MZXW6", [], false],
  ["base32", "MZXW6YTBMY", [102, 111, 111, 98, 97], false],
  ["base32", "MY======", [102], true],
  ["base32", "MZXW6===", [102, 111, 111], true],
  ["base32", "MY=", [], false],
  ["base32", "MZ======", [102], false],
  ["base32hex", "CO", [], false],
  ["base16", "fF0", [255], false],
  ["base2msbf", "011001100", [102], false],
  ["base2lsbf", "10000000", [1], true],
] as const) {
  for (const split of [false, true]) test(`${encoding} preserves partial output for ${JSON.stringify(input)} (split=${split})`, async () => {
    const output: number[] = [], errors: number[] = [];
    const bytes = new TextEncoder().encode(input);
    const result = await createBaseCommand("basenc", Infinity).execute({
      command: "basenc", args: [`--${encoding}`, "-d"], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
      stdin: (async function* () {if (split) {for (const byte of bytes) yield Uint8Array.of(byte);} else yield bytes;})(),
      stdout: {async write(bytes) {output.push(...bytes);}}, stderr: {async write(bytes) {errors.push(...bytes);}},
      signal: new AbortController().signal
    });
    assert.deepEqual(output, expected);
    assert.equal(result.exitCode, valid ? 0 : 1);
    assert.equal(new TextDecoder().decode(Uint8Array.from(errors)), valid ? "" : "basenc: invalid input\n");
  });
}

test("the synchronous Base32 shortcut retains its byte and validation boundaries", () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  for (const [input, expected] of [["MY", undefined], ["MZXW6", undefined], ["MY======", "f"], ["MY=", undefined], ["MZ======", undefined], ["AA======", undefined], ["74======", undefined]] as const) {
    assert.deepEqual(evalSyncBase32(encode(input), ["-d"]), expected === undefined ? undefined : encode(expected));
  }
  assert.equal(evalSyncBase32(encode("M\rY"), ["-di"]), undefined);
  assert.deepEqual(evalSyncBase32(encode("M\rY======"), ["-di"]), encode("f"));
});

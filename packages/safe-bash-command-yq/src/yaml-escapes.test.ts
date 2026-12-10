import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {parse} from "yaml";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";

// Escaped YAML input and expected output checked against Mike yq 4.54.3.
const escapes = [
  [0, "\\0"], [1, "\\x01"], [7, "\\a"], [8, "\\b"], [9, "\\t"],
  [10, "\\n"], [11, "\\v"], [12, "\\f"], [13, "\\r"], [27, "\\e"],
  [31, "\\x1F"], [127, "\\x7F"], [128, "\\x80"], [133, "\\N"],
  [159, "\\x9F"], [0x2028, "\\L"], [0x2029, "\\P"], [0xfeff, "\\uFEFF"],
  [0xfffe, "\\uFFFE"], [0xffff, "\\uFFFF"], [0x1f600, "\\U0001F600"],
  [0x10ffff, "\\U0010FFFF"], [34, '\\"'], [92, "\\\\"],
] as const;

async function run(args: string[], input: string, fs = createMemoryFuseFileSystem(), maxOutputBytes?: number) {
  let stdout = "", stderr = "";
  const result = await createYqCommand({limits: maxOutputBytes === undefined ? {} : {maxOutputBytes}}).execute({
    command: "yq", ...createCommandArguments(args), cwd: "/", env: {}, fs: fs,
    stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  return [result.exitCode, stdout, stderr] as const;
}

for (const [code, escaped] of escapes) test(`yq YAML escapes U+${code.toString(16)} in values and keys`, async () => {
  const value = `a${String.fromCodePoint(code)}b`;
  const scalar = `"a\\U${code.toString(16).padStart(8, "0")}b"`;
  const expected = `"a${escaped}b"`;
  for (const [input, output] of [
    [scalar, expected],
    [`a: ${scalar}`, `a: ${expected}`],
    [`${scalar}: 1`, [10, 13, 133, 0x2028, 0x2029].includes(code) ? `? ${expected}\n: 1` : `${expected}: 1`],
    [`a:\n  - ${scalar}`, `a:\n  - ${expected}`],
  ]) {
    const result = await run(["--unwrapScalar=false", "."], `${input}\n`);
    assert.deepEqual(result, [0, `${output}\n`, ""]);
    assert.deepEqual(parse(result[1]), parse(`${input}\n`));
  }
  assert.deepEqual(await run(["--unwrapScalar=false", ".a"], `a: ${scalar}\n`), [0, `${expected}\n`, ""]);
  assert.deepEqual(await run([".a"], `a: ${scalar}\n`), [0, `${value}\n`, ""]);
  const json = await run(["-ojson", ".a"], `a: ${scalar}\n`);
  assert.equal(json[0], 0, json[2]);
  assert.equal(JSON.parse(json[1]), value);
});

test("yq escapes saved YAML without changing comments or ordinary Unicode", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/doc.yml", new TextEncoder().encode('# heading\na: "a\\Nb" # note\nb: λ\nc: "λ"\n'));
  assert.deepEqual(await run(["-i", ".", "/doc.yml"], "", fs), [0, "", ""]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/doc.yml")), '# heading\na: "a\\Nb" # note\nb: λ\nc: "λ"\n');
  for (const value of ["a\x7fb", "a\ufeffb", "a😀b"]) {
    const result = await run(["."], `a: ${value}\n`);
    assert.equal(result[0], 0, result[2]);
    assert.deepEqual(parse(result[1]), {a: value});
    assert.ok(result[1].includes('"a\\'));
  }
});

test("yq counts expanded YAML escapes against its output limit", async () => {
  const result = await run(["--unwrapScalar=false", "."], '"\\U0001F600\\U0001F600"', undefined, 16);
  assert.equal(result[0], 1);
  assert.equal(result[1], "");
  assert.match(result[2], /maxOutputBytes/);
});

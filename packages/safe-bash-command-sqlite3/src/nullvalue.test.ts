import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";

for (const [argument, expected] of [
  [String.raw`"a\tb"`, "a\tb\n"],
  [String.raw`"a\"b"`, 'a"b\n'],
  [String.raw`"a\""`, 'a"\n'],
  [String.raw`'a\tb'`, "a\\tb\n"],
  ['""', "\n"],
  [String.raw`"\xC3\xA9"`, "é\n"],
  [String.raw`"a\0tail"`, "a\n"],
] as const) test(`nullvalue decodes its argument: ${argument}`, async () => {
  const script = `.nullvalue ${argument}\nSELECT NULL;`;
  const stdout: Uint8Array[] = [];
  let stderr = "";
  const result = await createSqlite3Command().execute({
    command: "sqlite3", ...createCommandArguments([":memory:"]), cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(script), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout.push(bytes.slice());}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, Buffer.concat(stdout).toString(), stderr], [0, expected, ""]);
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(script), [":memory:"]), expected);
});

for (const argument of ["", "one two"]) for (const bail of [false, true]) {
  test(`nullvalue rejects ${JSON.stringify(argument)} and preserves its setting (bail=${bail})`, async () => {
    const script = `.nullvalue before\n.nullvalue ${argument}\nSELECT NULL;`;
    const args = [...(bail ? ["-bail"] : []), ":memory:"];
    let stdout = "", stderr = "";
    const result = await createSqlite3Command().execute({
      command: "sqlite3", ...createCommandArguments(args), cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(script), signal: new AbortController().signal,
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    });
    assert.deepEqual([result.exitCode, stdout, stderr], [1, bail ? "" : "before\n", "Usage: .nullvalue STRING\n"]);
    assert.equal(evalSyncSqlite3(new TextEncoder().encode(script), args), undefined);
  });
}

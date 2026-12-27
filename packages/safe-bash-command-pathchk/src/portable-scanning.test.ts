import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPathchkCommand } from "./index.js";

test("portable ASCII operands need no encoded path copies or filesystem lookups", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const values = createCommandArguments(["-p", ...Array.from({ length: 256 }, (_, index) =>
    `//abcdefghijklm/${index}/./../file///`)]);
  const encode = t.mock.method(TextEncoder.prototype, "encode");
  const lookup = t.mock.method(fs, "lookup");
  const result = await createPathchkCommand().execute({
    command: "pathchk", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write() { assert.fail("unexpected output"); } },
    stderr: { async write() { assert.fail("unexpected diagnostic"); } },
    signal: new AbortController().signal,
  });
  assert.equal(result.exitCode, 0);
  assert.equal(lookup.mock.callCount(), 0);
  assert.equal(encode.mock.callCount(), 0);
});

test("portable scanning retains ASCII boundaries and whole Unicode diagnostics", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  for (const [name, expected] of [
    ["AZaz09._-/", ""],
    ["@", "pathchk: non-portable character '@' in file name '@'\n"],
    ["[", "pathchk: non-portable character '[' in file name '['\n"],
    ["`", "pathchk: non-portable character '`' in file name '`'\n"],
    ["{", "pathchk: non-portable character '{' in file name '{'\n"],
    [":", "pathchk: non-portable character ':' in file name ':'\n"],
    ["😀", "pathchk: non-portable character '\\360' in file name ''$'\\360\\237\\230\\200'\n"],
  ]) {
    let stderr = "";
    const result = await createPathchkCommand().execute({
      command: "pathchk", args: ["-p", name!], cwd: "/", env: {}, fs,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write() { assert.fail("unexpected output"); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.equal(result.exitCode, expected ? 1 : 0, name);
    assert.equal(stderr, expected, name);
  }
});

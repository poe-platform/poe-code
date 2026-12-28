import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, shellValueFromBytes } from "safe-bash-contracts";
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

for (const option of ["-p", "--portability"]) {
  for (const [bytes, expected] of [
    [[0xff], "pathchk: non-portable character '\\377' in file name ''$'\\377'\n"],
    [[0x80, 0x61], "pathchk: non-portable character '\\200' in file name ''$'\\200''a'\n"],
    [[0x61, 0x2f, 0xfe], "pathchk: non-portable character '\\376' in file name 'a/'$'\\376'\n"],
    [[0xc3], "pathchk: non-portable character '\\303' in file name ''$'\\303'\n"],
    [[0x61], ""],
    [[0xef, 0xbf, 0xbd], "pathchk: non-portable character '\\357' in file name ''$'\\357\\277\\275'\n"],
    [[0xc3, 0xa9], "pathchk: non-portable character '\\303' in file name ''$'\\303\\251'\n"],
    [[0xff, 0x27, 0x61], "pathchk: non-portable character '\\377' in file name ''$'\\377'\\''a'\n"],
    [[0xff, 0x07, 0x5c, 0xfe], "pathchk: non-portable character '\\377' in file name ''$'\\377\\a''\\'$'\\376'\n"],
    [[0x61, 0x27, 0x62], "pathchk: non-portable character '\\'' in file name \"a'b\"\n"],
    [[0x61, 0x07, 0x62], "pathchk: non-portable character '\\a' in file name 'a'$'\\a''b'\n"],
  ] as const) {
    test(`${option} preserves filename bytes ${bytes.map(byte => byte.toString(16)).join(" ")}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const lookup = t.mock.method(fs, "lookup");
      const carrier = createCommandArguments([option, "--", shellValueFromBytes(Uint8Array.from(bytes))]);
      let stderr = "";
      const result = await createPathchkCommand().execute({
        command: "pathchk", args: carrier.args, argumentValues: carrier, cwd: "/work", env: { LC_ALL: "C" }, fs,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write() { assert.fail("unexpected output"); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
        signal: new AbortController().signal,
      });
      assert.equal(result.exitCode, expected ? 1 : 0);
      assert.equal(stderr, expected);
      assert.equal(lookup.mock.callCount(), 0);
    });
  }
}

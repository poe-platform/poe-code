import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, FsError, shellValueFromBytes } from "safe-bash-contracts";
import { run } from "./test-helpers.js";

// Recorded GNU diffutils 3.12 diagnostics in LC_ALL=C.
const cases = [
  ["missing", "'missing'", "missing"],
  ["é", "'\\303\\251'", "''$'\\303\\251'"],
  ["a'b", "'a\\'b'", '"a\'b"'],
  ["a\nb", "'a\\nb'", "'a'$'\\n''b'"],
  ["a\\b", "'a\\\\b'", "'a\\b'"],
  ["a b", "'a b'", "'a b'"],
] as const;

for (const [name, quoted, pathQuoted] of cases) {
  test(`EOF preserves filename bytes: ${JSON.stringify(name)}`, async () => {
    const fs = createMemoryFuseFileSystem();
    // Exercise both an empty input and unequal nonempty comparison blocks.
    for (const prefix of ["", "a"]) {
      await writeFuseFile(fs, `/${name}`, Buffer.from(prefix));
      assert.deepEqual(await run([name, "-"], undefined, Buffer.from(`${prefix}x`), { fs }), {
        exitCode: 1, stdout: "", stderr: `cmp: EOF on ${quoted} ${prefix ? "after byte 1, in line 1" : "which is empty"}\n`,
      });
    }
  });

  test(`invalid counts quote argument bytes: ${JSON.stringify(name)}`, async () => {
    for (const [args, option] of [
      [["-n", name], "bytes"],
      [["-i", name], "ignore-initial"],
      [["-i", `0:${name}`], "ignore-initial"],
      [["left", "right", name], "ignore-initial"],
    ] as const) {
      assert.deepEqual(await run([...args]), {
        exitCode: 2, stdout: "", stderr: `cmp: invalid --${option} value ${quoted}\ncmp: Try 'cmp --help' for more information.\n`,
      });
    }
    assert.deepEqual(await run(["-i", `${name}:0`]), {
      exitCode: 2, stdout: "", stderr: `cmp: invalid --ignore-initial value ${quoted.slice(0, -1)}:0'\ncmp: Try 'cmp --help' for more information.\n`,
    });
  });

  test(`filesystem errors shell-quote filenames: ${JSON.stringify(name)}`, async () => {
    assert.deepEqual(await run([name, "-"]), {
      exitCode: 2, stdout: "", stderr: `cmp: ${pathQuoted}: No such file or directory\n`,
    });
    assert.deepEqual(await run(["-s", name, "-"]), { exitCode: 2, stdout: "", stderr: "" });
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, `/${name}`, Buffer.from("a"));
    assert.deepEqual(await run(["-s", name, "-"], undefined, undefined, {
      fs: { ...fs, async read() { throw new FsError("EIO"); } },
    }), { exitCode: 2, stdout: "", stderr: `cmp: ${pathQuoted}: Input/output error\n` });
  });
}

test("invalid UTF-8 argument bytes remain distinct from replacement characters", async () => {
  for (const [args, stderr] of [
    [["-n", shellValueFromBytes(Uint8Array.of(255))], "cmp: invalid --bytes value '\\377'\ncmp: Try 'cmp --help' for more information.\n"],
    [[shellValueFromBytes(Uint8Array.of(255)), "-"], "cmp: ''$'\\377': No such file or directory\n"],
  ] as const) {
    const argumentValues = createCommandArguments(args);
    assert.deepEqual(await run(argumentValues.args, undefined, undefined, { argumentValues }), {
      exitCode: 2, stdout: "", stderr,
    });
  }
});

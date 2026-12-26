import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, shellValueFromBytes } from "safe-bash-contracts";
import { metadata, run } from "./test-helpers.js";

// Recorded GNU coreutils 9.10 output for d/ascii (5 bytes, mtime 946684800s).
const fixtures = [
  ["41ff25735a", "350941ff3934363638343830305a09642f617363696900"],
  ["41fe25735a", "350941fe3934363638343830305a09642f617363696900"],
  ["41c3a925735a", "350941c3a93934363638343830305a09642f617363696900"],
  ["4125735a", "3509413934363638343830305a09642f617363696900"],
] as const;

test("du does not strip a leading BOM from a named time style", async () => {
  const result = await run(["--time", "--time-style=\ufeffiso"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /invalid argument '.*iso' for '--time-style'/u);
});

for (const locale of ["C", "C.UTF-8"]) {
  test(`du preserves recorded time format bytes in ${locale}`, async t => {
    const backing = createMemoryFuseFileSystem();
    try {
      await mkdirFusePath(backing, "/d");
      await writeFuseFile(backing, "/d/ascii", Buffer.from("ascii"));
      await writeFuseFile(backing, "/d/other", Buffer.from("not selected"));
      assert.deepEqual(Buffer.from(await readFuseFile(backing, "/d/ascii")), Buffer.from("ascii"));
      const fs = metadata(backing, stat => ({ ...stat, mtimeNs: 946_684_800_000_000_000n }));
      for (const [format, expected] of fixtures) {
        for (const option of ["--time-style=", "--time-style", "--time-st="]) {
          await t.test(`${option}/${format}`, async () => {
            const value = shellValueFromBytes(Buffer.concat([
              Buffer.from(option.endsWith("=") ? option + "+" : "+"), Buffer.from(format, "hex"),
            ]));
            const values = createCommandArguments(["-0", "-b", "--time",
              ...(option.endsWith("=") ? [value] : [option, value]), "d/ascii"]);
            const stdout: Uint8Array[] = [];
            const result = await run(values.args, {}, { fs, argumentValues: values, env: { LC_ALL: locale, TZ: "UTC" },
              stdout: { async write(bytes) { stdout.push(bytes.slice()); } } });
            assert.equal(result.exitCode, 0, result.stderr);
            assert.equal(result.stderr, "");
            assert.deepEqual(Buffer.concat(stdout), Buffer.from(expected, "hex"));
          });
        }
      }
    } finally { await backing.destroy(); }
  });
}

test("du preserves bytes around directives at exact argument and output limits", async () => {
  const backing = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(backing, "/a", new Uint8Array(5));
    const fs = metadata(backing, stat => ({ ...stat, mtimeNs: 0n }));
    const values = createCommandArguments(["-b0", "--time", "--time-style", shellValueFromBytes(Buffer.from("2bff2573fe", "hex")), "a"]);
    for (const maxOutputBytes of [8, 7]) {
      let live = 0;
      const stdout: Uint8Array[] = [];
      const result = await run(values.args, { limits: { maxArgumentBytes: 27, maxOutputBytes } },
        { fs, argumentValues: values, stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
          memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } } });
      assert.equal(result.exitCode, maxOutputBytes === 8 ? 0 : 1, result.stderr);
      assert.deepEqual(Buffer.concat(stdout), Buffer.from(maxOutputBytes === 8 ? "3509ff30fe096100" : "", "hex"));
      assert.equal(result.stderr, "");
      assert.equal(live, 0);
    }
  } finally { await backing.destroy(); }
});

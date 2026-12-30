import assert from "node:assert/strict";
import test from "node:test";
import { readFuseDirectory, readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { fixture, run } from "./test-helpers.js";

// Recorded GNU coreutils 9.7 and 9.12 results. -T avoids the early rename path.
const unchanged = { existing: "old data\n", source: "new data\n" };
const moved = { existing: "old data\n", new: "new data\n" };
const cases: { args: string[]; target: string; exitCode: number; files: Record<string, string> }[] = [];
for (const pair of [
  ["--backup=none", "-n"],
  ["--backup=none", "--no-clob"],
  ["--backup=none", "--update=none"],
  ["--backup=none", "--update=none-fail"],
  ["--backup=numbered", "-n"],
  ["--backup=numbered", "--update=none"],
  ["--suffix=.bak", "--update=none-fail"],
  ["-b", "-n"],
]) {
  for (const args of [pair, [...pair].reverse()]) {
    for (const target of ["existing", "new"]) cases.push({ args, target, exitCode: 1, files: unchanged });
  }
}
cases.push(
  { args: ["-n"], target: "existing", exitCode: 0, files: unchanged },
  { args: ["-n"], target: "new", exitCode: 0, files: moved },
  { args: ["--update=none"], target: "existing", exitCode: 0, files: unchanged },
  { args: ["--update=none-fail"], target: "existing", exitCode: 1, files: unchanged },
  { args: ["--update=none-fail"], target: "new", exitCode: 0, files: moved },
  { args: ["--backup=none"], target: "existing", exitCode: 0, files: { existing: "new data\n" } },
  { args: ["--backup=numbered", "--update=all"], target: "existing", exitCode: 0,
    files: { existing: "new data\n", "existing.~1~": "old data\n" } },
  { args: ["--backup=numbered", "--update=older"], target: "new", exitCode: 0, files: moved },
);

for (const { args, target, exitCode, files } of cases) {
  test(`mv -T ${args.join(" ")} source ${target} matches recorded reference`, async t => {
    const fs = await fixture(unchanged);
    t.after(() => fs.destroy());
    const result = await run("mv", ["-T", ...args, "source", target], { fs });
    const actualFiles: Record<string, string> = {};
    for (const entry of await readFuseDirectory(fs, "/work")) {
      const name = Buffer.from(entry.name).toString();
      actualFiles[name] = Buffer.from(await readFuseFile(fs, `/work/${name}`)).toString();
    }
    assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderrPresent: Boolean(result.stderr), files: actualFiles },
      { exitCode, stdout: "", stderrPresent: exitCode !== 0, files });
    if (args.length === 2 && exitCode === 1) assert.match(result.stderr, /options --backup .* mutually exclusive/);
  });
}

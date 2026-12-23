import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createDfCommand, evalSyncDf } from "./index.js";

// GNU coreutils 9.4 accepts these names; GNU 9.7 gnulib human.c ARGMATCH
// accepts every nonempty prefix, case-sensitively, after optional grouping.
// Output counts use a fixed virtual mount, independent of host counters.
const cases: Array<{ args: string[]; stdout?: string; stderr?: string }> = [
  { args: ["-h"], stdout: " Size\n 8.0K\n" },
  { args: ["-H"], stdout: " Size\n 8.2k\n" },
];
for (const [name, stdout] of [["human-readable", " Size\n 8.0K\n"], ["si", " Size\n 8.2k\n"]] as const) {
  for (let length = 1; length <= name.length; length++) {
    const prefix = name.slice(0, length);
    for (const args of [[`-B${prefix}`], [`--block-size=${prefix}`]]) {
      cases.push({ args, stdout });
      cases.push({ args: ["-k", ...args], stdout });
      cases.push({ args: [...args, "-k"], stdout: "1K-blocks\n        8\n" });
    }
  }
}
cases.push(
  { args: ["-B", "'human"], stdout: " Size\n 8.0K\n" },
  { args: ["--block-size", "'s"], stdout: " Size\n 8.2k\n" },
);
for (const size of ["", "'", "H", "SI", "human-readablex", "sii", " h", "h "]) {
  cases.push({ args: [`--block-size=${size}`], stderr: `df: invalid --block-size argument '${size}'\n` });
}

for (const { args: options, stdout: expected, stderr: error } of cases) {
  test(`df named block size ${JSON.stringify(options)} in async and sync execution`, async t => {
    const command = createDfCommand({ mounts: [{ source: "disk", fstype: "vfs", target: "/",
      totalBytes: 8192, usedBytes: 2048, totalInodes: 10, usedInodes: 2 }] });
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const args = [...options, "--output=size", "/"];
    const env = { LC_ALL: "C" };
    let stdout = "", stderr = "";
    const result = await command.execute({
      command: "df", args, cwd: "/", env, fs,
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, {
      exitCode: expected === undefined ? 1 : 0, stdout: expected ?? "", stderr: error ?? "",
    });
    assert.equal(evalSyncDf(args, "/", env, () => assert.fail("unexpected inspection"), command.execute), expected);
  });
}

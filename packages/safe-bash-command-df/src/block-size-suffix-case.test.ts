import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createDfCommand, evalSyncDf } from "./index.js";

// Recorded GNU coreutils 9.4 argument acceptance; counts use a fixed virtual
// mount instead of host counters. The unit is flexible, but B/iB is exact.
for (const [size, expected] of [
  ["1kb", undefined],
  ["1Kb", undefined],
  ["1KIB", undefined],
  ["1Kib", undefined],
  ["1KB", "1kB-blocks\n         9\n"],
  ["1KiB", "1K-blocks\n        8\n"],
  ["1miB", "1M-blocks\n        1\n"],
  ["1MB", "1MB-blocks\n         1\n"],
] as const) {
  for (const option of ["-B", "--block-size"] as const) {
    test(`df preserves suffix case in ${option} ${size}`, async () => {
      const command = createDfCommand({ mounts: [{ source: "disk", fstype: "vfs", target: "/",
        totalBytes: 8192, usedBytes: 2048, totalInodes: 10, usedInodes: 2 }] });
      const args = [option === "-B" ? `-B${size}` : `--block-size=${size}`, "--output=size", "/"];
      const env = { LC_ALL: "C" };
      let stdout = "", stderr = "";
      const result = await command.execute({
        command: "df", args, cwd: "/", env, fs: createMemoryFuseFileSystem(),
        stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(evalSyncDf(args, "/", env, () => undefined, command.execute), expected);
      assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, expected === undefined
        ? { exitCode: 1, stdout: "", stderr: `df: invalid ${option} argument '${size}'\n` }
        : { exitCode: 0, stdout: expected, stderr: "" });
    });
  }
}

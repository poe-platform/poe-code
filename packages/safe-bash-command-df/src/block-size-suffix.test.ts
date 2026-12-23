import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createDfCommand, evalSyncDf } from "./index.js";

// GNU coreutils 9.7 human_options/xstrtoumax: binary suffixes require
// both a unit and the complete iB ending; bare units use powers of 1024.
// GNU coreutils 9.4 also rejects numeric counts with standalone B/b.
const mounts = [{ source: "disk", fstype: "vfs", target: "/",
  totalBytes: 1024000, usedBytes: 0, totalInodes: 10, usedInodes: 0 }];

for (const [size, expected] of [
  ["1B", undefined],
  ["1b", undefined],
  ["1Ki", undefined],
  ["1iB", undefined],
  ["1", "1B-blocks\n  1024000\n"],
  ["1KiB", "1K-blocks\n     1000\n"],
  ["1KB", "1kB-blocks\n      1024\n"],
  ["1K", "1K-blocks\n     1000\n"],
] as const) {
  for (const [option, name] of [[`-B${size}`, "-B"], [`--block-size=${size}`, "--block-size"]] as const) {
    test(`df validates ${option} before filesystem access in async and sync execution`, async () => {
      const args = [option, "--output=size", ...(expected === undefined ? ["/file"] : [])];
      const fs = new Proxy(createMemoryFuseFileSystem(), {
        get() { assert.fail("block-size validation must precede filesystem access"); },
      });
      // Check default traversal as well as configured mounts for malformed input.
      for (const configuredMounts of expected === undefined ? [mounts, undefined] : [mounts]) {
        const command = createDfCommand({ mounts: configuredMounts });
        let stdout = "", stderr = "";
        const result = await command.execute({
          command: "df", args, cwd: "/", env: { LC_ALL: "C" }, fs,
          stdin: toByteSource(""), signal: new AbortController().signal,
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, expected === undefined
          ? { exitCode: 1, stdout: "", stderr: `df: invalid ${name} argument '${size}'\n` }
          : { exitCode: 0, stdout: expected, stderr: "" });
        assert.equal(evalSyncDf(args, "/", { LC_ALL: "C" }, () => {
          assert.fail("block-size validation must precede synchronous filesystem inspection");
        }, command.execute), expected);
      }
    });
  }
}

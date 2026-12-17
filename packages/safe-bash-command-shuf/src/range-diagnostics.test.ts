import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe } from "safe-bash-contracts";
import { createShufCommand } from "./index.js";

// GNU coreutils 9.7 shuf.c quotes optarg for both malformed range bounds.
for (const [range, suffix] of [
  ["abc-3", ""], ["1-abc", ""], ["1-", ""], ["-3", ""],
  ["3-1", ""], ["3", ""],
  ["18446744073709551616-3", ": Value too large for defined data type"],
  ["1-18446744073709551616", ": Value too large for defined data type"],
] as const) {
  test(`invalid range ${range} reports the whole argument before opening output`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stdout = "";
    let stderr = "";
    const result = await createShufCommand().execute({
      command: "shuf", args: ["-i", range, "-o", "/output"], cwd: "/", env: { LC_ALL: "C" }, fs,
      stdin: createBytePipe().readable,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.equal(result.exitCode, 1);
    assert.equal(stdout, "");
    assert.equal(stderr, `shuf: invalid input range: '${range}'${suffix}\n`);
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  });
}

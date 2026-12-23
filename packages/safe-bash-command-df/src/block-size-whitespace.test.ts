import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createDfCommand, evalSyncDf } from "./index.js";

// Recorded GNU coreutils 9.4 argument acceptance, independent of host counters.
// The remaining whitespace cases follow GNU 9.7 human_options/xstrtoumax:
// only the numeric count accepts leading C-locale whitespace.
for (const [size, status] of [
  [" 8", 0], ["8 ", 1], ["8\t", 1], ["8 KB", 1],
  ["\t\n\v\f\r 8", 0], ["8\n", 1], ["8K ", 1],
  ["' 8", 0], ["'8 ", 1], [" +8", 0],
  ["\u00a08", 1], ["8\u00a0", 1], [" K", 1],
  [" human-readable", 1], ["human-readable ", 1], ["si\t", 1],
] as const) {
  for (const [option, name] of [[`-B${size}`, "-B"], [`--block-size=${size}`, "--block-size"]] as const) {
    test(`df block-size whitespace ${JSON.stringify(option)} in async and sync execution`, async () => {
      const command = createDfCommand({ mounts: [{ source: "disk", fstype: "vfs", target: "/",
        totalBytes: 8192, usedBytes: 2048, totalInodes: 10, usedInodes: 2 }] });
      const args = [option, "--output=size"];
      const env = { LC_ALL: "C" };
      let stdout = "", stderr = "";
      const result = await command.execute({
        command: "df", args, cwd: "/", env, fs: createMemoryFuseFileSystem(),
        stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      const expected = status === 0 ? "8B-blocks\n     1024\n" : undefined;
      assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, {
        exitCode: status, stdout: expected ?? "",
        stderr: status === 0 ? "" : `df: invalid ${name} argument '${size}'\n`,
      });
      assert.equal(evalSyncDf(args, "/", env, () => assert.fail("unexpected inspection"), command.execute), expected);
    });
  }
}

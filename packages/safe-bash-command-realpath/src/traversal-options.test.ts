import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readlinkFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createRealpathCommand } from "./index.js";

// GNU coreutils 9.7: the last of -L, -P, and -s selects traversal.
for (const [options, expected] of [
  [["-s", "-L"], "/target/child\n/work/file\n"],
  [["-sL"], "/target/child\n/work/file\n"],
  [["--strip", "--logical"], "/target/child\n/work/file\n"],
  [["--no-symlinks", "--logical"], "/target/child\n/work/file\n"],
  [["-L", "-s"], "/work/link\n/work/file\n"],
  [["-Ls"], "/work/link\n/work/file\n"],
  [["-s", "-P"], "/target/child\n/target/file\n"],
  [["-sP"], "/target/child\n/target/file\n"],
  [["-Ps"], "/work/link\n/work/file\n"],
] as const) {
  test(`realpath ${options.join(" ")} uses the last traversal option`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await mkdirFusePath(fs, "/work");
      await mkdirFusePath(fs, "/target");
      await mkdirFusePath(fs, "/target/child");
      await writeFuseFile(fs, "/work/file", new Uint8Array());
      await writeFuseFile(fs, "/target/file", new Uint8Array());
      await symlinkFusePath(fs, "/target/child", "/work/link");
      const values = createCommandArguments([...options, "link", "link/../file"]);
      let stdout = "", stderr = "";
      const result = await createRealpathCommand().execute({
        command: "realpath", args: values.args, argumentValues: values, cwd: "/work", env: {},
        fs, stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, {
        exitCode: 0, stdout: expected, stderr: "",
      });
      assert.equal(await readlinkFusePath(fs, "/work/link"), "/target/child");
    } finally {
      await fs.destroy();
    }
  });
}

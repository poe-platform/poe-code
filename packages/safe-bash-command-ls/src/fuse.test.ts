import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createLsCommand } from "./index.js";

test("ls accepts a direct inode filesystem and preserves exact file sizes", async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/note", new Uint8Array([1, 2, 3]));
  let stdout = "", stderr = "";
  const result = await createLsCommand().execute({ command: "ls", args: ["-l", "--time-style=+%Y", "/note"], fs: backing, cwd: "/", env: {},
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.match(stdout, / 3 [0-9]{4} \/note\n$/u);
});

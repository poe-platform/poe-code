import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createOdCommand } from "../src/commands/od/index.js";

test("bundled od omits the zero address after a directory read fails", async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    await mkdirFusePath(fs, "/dir");
    const result = await createOdCommand().execute({
      command: "od", args: createCommandArguments(["-tx1", "/dir"]).args,
      cwd: "/", env: {}, fs, stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 1);
    assert.equal(stdout, "");
    assert.match(stderr, /EISDIR/);
  } finally {
    await fs.destroy();
  }
});

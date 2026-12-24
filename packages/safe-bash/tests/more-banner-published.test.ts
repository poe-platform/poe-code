import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createMoreCommand } from "../src/commands/more/index.js";

test("bundled more prints a single-file banner and leaves stdin unheaded", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/data.txt", Buffer.from("alpha\nbeta\n"));
  for (const [args, expected] of [
    [["data.txt"], "::::::::::::::\ndata.txt\n::::::::::::::\nalpha\nbeta\n"],
    [[], "alpha\nbeta\n"],
  ] satisfies [string[], string][]) {
    let stdout = "";
    const result = await createMoreCommand().execute({
      command: "more", args, cwd: "/", env: {}, fs,
      stdin: toByteSource("alpha\nbeta\n"), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write() { assert.fail("unexpected diagnostic"); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(stdout, expected);
  }
});

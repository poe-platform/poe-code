import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createLsCommand } from "../src/commands/ls/index.js";

test("bundled ls admits explicit operands and balances column rendering memory", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/d");
  for (const name of ["a", "b", "z"]) await writeFuseFile(fs, `/d/${name}`, new Uint8Array());
  let stdout = "", calls = 0, live = 0;
  const reason = { exhausted: true };
  const context: CommandContext = {
    command: "ls", args: ["-C", "/d/a", "/d/b", "/d/z"], fs, cwd: "/", env: {},
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { assert.ok(live > 0); stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write() { assert.fail("unexpected diagnostic"); } },
    memoryBudget: { reserve() { calls++; throw reason; } },
  };
  await assert.rejects(Promise.resolve(createLsCommand().execute(context)), error => error === reason);
  assert.equal(calls, 1);
  assert.equal(stdout, "");
  const result = await createLsCommand().execute({ ...context,
    memoryBudget: { reserve(bytes) {
      live += bytes;
      let released = false;
      return () => { assert.equal(released, false); released = true; live -= bytes; };
    } },
  });
  assert.equal(result.exitCode, 0);
  assert.equal(stdout, "/d/a  /d/b  /d/z\n");
  assert.equal(live, 0);
});

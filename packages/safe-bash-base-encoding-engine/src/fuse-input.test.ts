import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createBaseCommand } from "./base.js";

for (const maximum of [Infinity, 2]) test(`base64 reads a FUSE-only operand and releases its handle, budget ${maximum}`, async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/input", new TextEncoder().encode("hello"));
  let acquired = 0, released = 0;
  const core = backing;
  const openSnapshot = core.openSnapshot;
  assert.ok(openSnapshot);
  const fs = { ...core,
    async openSnapshot(...args: Parameters<typeof openSnapshot>) { acquired++; return openSnapshot(...args); },
    async release(...args: Parameters<typeof core.release>) { released++; return core.release(...args); },
  };
  let stdout = "", stderr = "";
  const context: CommandContext = {
    command: "base64", args: ["/input"], cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  };
  const result = await createBaseCommand("base64", maximum).execute(context);
  assert.equal(result.exitCode, maximum === Infinity ? 0 : 1, stderr);
  assert.equal(stdout, maximum === Infinity ? "aGVsbG8=\n" : "");
  assert.equal(acquired, 1);
  assert.equal(released, 1);
  await core.destroy();
});

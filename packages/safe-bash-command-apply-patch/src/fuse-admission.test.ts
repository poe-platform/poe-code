import { writeFuseFile, readFuseDirectory, readFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type FuseFileSystem } from "safe-bash-contracts";
import { createApplyPatchCommand } from "./index.js";

for (const unsupported of ["publish", "identity"] as const) test(`native mutation admission rejects ${unsupported} before creating parents or changing earlier files`, async () => {
  const memory = createMemoryFuseFileSystem(), core = memory;
  await writeFuseFile(memory, "/old", Buffer.from("old\n"));
  const fs: FuseFileSystem = { ...core,
    async getattr(...args) {
      const stat = await core.getattr(...args);
      return unsupported === "identity" ? { ...stat, preserveIdentityPublication: false } : stat;
    },
  };
  if (unsupported === "publish") delete fs.publish;
  let diagnostic = "";
  try {
    const result = await createApplyPatchCommand().execute({
      command: "apply_patch", args: [], cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: toByteSource("*** Begin Patch\n*** Add File: nested/new\n+new\n*** Update File: old\n@@\n-old\n+changed\n*** End Patch\n"),
      stdout: { async write() { assert.fail("rejected admission cannot report success"); } },
      stderr: { async write(bytes) { diagnostic += Buffer.from(bytes).toString(); } },
    });
    assert.equal(result.exitCode, 1, diagnostic);
    assert.deepEqual((await readFuseDirectory(memory, "/")).map(entry => new TextDecoder().decode(entry.name)), ["old"]);
    assert.equal(Buffer.from(await readFuseFile(memory, "/old")).toString(), "old\n");
  } finally { await core.destroy(); }
});

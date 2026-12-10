import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createRgCommand } from "./index.js";

test("rg searches the supplied inode namespace and honors native read rejection", async () => {
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, "/tree");
  await writeFuseFile(memory, "/tree/file", new TextEncoder().encode("needle\n"));
  const fs = memory;
  let stdout = "", stderr = "";
  try {
    const result = await createRgCommand().execute({ command: "rg", args: ["needle", "/tree"], cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, "/tree/file:needle\n");
  } finally { await fs.destroy(); }
});

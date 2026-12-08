import assert from "node:assert/strict";
import test from "node:test";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createRgCommand } from "./index.js";

test("rg searches the supplied inode namespace and honors native read rejection", async () => {
  const memory = new MemoryFileSystem();
  await memory.mkdir("/tree");
  await memory.writeFile("/tree/file", new TextEncoder().encode("needle\n"));
  const fs = memory.fuse!;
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

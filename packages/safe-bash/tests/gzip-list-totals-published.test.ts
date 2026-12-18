import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createGzipCommand } from "../src/commands/gzip/index.js";

test("bundled gzip retains listing totals when another operand is missing", async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    await writeFuseFile(fs, "/f.gz", Buffer.from("1f8b0800000000000003cb48cdc9c9e7020020303a3606000000", "hex"));
    const result = await createGzipCommand().execute({
      command: "gzip", args: ["-l", "f.gz", "missing.gz"], cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 1);
    assert.equal(stderr, "gzip: ENOENT: no such file or directory '/missing.gz'\n");
    assert.equal(stdout, "         compressed        uncompressed  ratio uncompressed_name\n"
      + "                 26                   6 -33.3% f\n"
      + "                 26                   6 -33.3% (totals)\n");
  } finally { await fs.destroy(); }
});

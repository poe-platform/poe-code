import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createGzipCommand } from "../src/commands/gzip/index.js";

test("bundled gzip applies GZIP compression defaults before command-line levels", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const args of [[], ["-9"]]) {
      const stdout: Uint8Array[] = [];
      let stderr = "";
      const result = await createGzipCommand().execute({
        command: "gzip", args, cwd: "/", env: { GZIP: "-1" }, fs,
        signal: new AbortController().signal, stdin: toByteSource("hello\n"),
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.equal(Buffer.concat(stdout)[8], args.length ? 2 : 4);
    }
  } finally { await fs.destroy(); }
});

import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createZgrepCommand } from "./index.js";

// GNU gzip 1.12 zgrep keeps gzip diagnostics visible with grep -s/--no-messages.
for (const flag of ["", "-s", "--no-messages"]) {
  for (const kind of ["truncated", "valid", "limit", "pattern-file"] as const) {
    test(`zgrep ${flag} preserves ${kind} input diagnostics`, async () => {
      const fs = createMemoryFuseFileSystem();
      const bytes = kind === "truncated" ? Buffer.from("1f8b0800", "hex") : gzipSync("hit\n");
      await writeFuseFile(fs, "/data.gz", bytes);
      let stdout = "", stderr = "";
      const args = createCommandArguments([
        ...(flag ? [flag] : []),
        ...(kind === "pattern-file" ? ["-f", "missing"] : ["hit"]), "data.gz",
      ]);
      const result = await createZgrepCommand(kind === "limit" ? { maxDecodedBytes: 2 } : {}).execute({
        command: "zgrep", args: args.args, argumentValues: args, fs, cwd: "/", env: {},
        stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, kind === "valid" ? 0 : 2);
      assert.equal(stdout, kind === "valid" ? "hit\n" : "");
      if (kind === "truncated") assert.match(stderr, /unexpected end|truncated/);
      else if (kind === "limit") assert.match(stderr, /decoded byte limit exceeded/);
      else if (kind === "pattern-file") assert.match(stderr, /missing/);
      else assert.equal(stderr, "");
      assert.deepEqual(await readFuseFile(fs, "/data.gz"), new Uint8Array(bytes));
    });
  }
}

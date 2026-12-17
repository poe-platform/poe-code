import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, readlinkFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createZdiffCommand } from "./index.js";

// GNU gzip 1.12 zdiff passes plain operands directly to diff. Compressed
// operands are decompressed first, even when diff receives --no-dereference.
for (const compressed of [false, true]) {
  for (const noDereference of [false, true]) {
    test(`zdiff compares ${compressed ? "compressed" : "plain"} symlinks through a linked directory with no-dereference=${noDereference}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const bytes = compressed ? gzipSync("same\n") : new TextEncoder().encode("same\n");
      const left = compressed ? "alias/left.gz" : "alias/left";
      const right = compressed ? "alias/right.gz" : "alias/right";
      try {
        await symlinkFusePath(fs, ".", "/alias");
        await writeFuseFile(fs, "/one", bytes);
        await writeFuseFile(fs, "/two", bytes);
        await symlinkFusePath(fs, "one", `/${left}`);
        await symlinkFusePath(fs, "two", `/${right}`);
        const args = createCommandArguments([...(noDereference ? ["--no-dereference"] : []), left, right]);
        let stdout = "", stderr = "";
        const compareLinks = noDereference && !compressed;
        const result = await createZdiffCommand({ maxDecodedBytes: 10 }).execute({
          command: "zdiff", args: args.args, argumentValues: args, fs, cwd: "/", env: {},
          stdin: toByteSource(""), signal: new AbortController().signal,
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, compareLinks
          ? { exitCode: 1, stdout: "Symbolic links alias/left and alias/right differ\n", stderr: "" }
          : { exitCode: 0, stdout: "", stderr: "" });
        assert.equal(await readlinkFusePath(fs, `/${left}`), "one");
        assert.equal(await readlinkFusePath(fs, `/${right}`), "two");
        assert.deepEqual(await readFuseFile(fs, "/one"), new Uint8Array(bytes));
        assert.deepEqual(await readFuseFile(fs, "/two"), new Uint8Array(bytes));
      } finally { await fs.destroy(); }
    });
  }
}

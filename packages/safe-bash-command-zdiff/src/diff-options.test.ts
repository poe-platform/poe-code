import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createZdiffCommand } from "./index.js";

test("zdiff forwards GNU diff options to its published dependency", async () => {
  const fs = createMemoryFuseFileSystem();
  const old = gzipSync("\na\tX\n"), next = gzipSync("\nb\tY\n");
  try {
    await writeFuseFile(fs, "/old.gz", old);
    await writeFuseFile(fs, "/new.gz", next);
    for (const [options, expectedCode, expectedOut] of [
      [["--unif", "--tabs=4", "--expand-t", "--suppress-b", "--speed", "-H", "-Lold", "-Lnew"], 1, "--- old\n+++ new\n@@ -1,2 +1,2 @@\n\n-a   X\n+b   Y\n"],
      [["--brief"], 1, "Files old.gz and new.gz differ\n"],
      [["--suppress"], 2, ""],
    ] as const) {
      const args = createCommandArguments([...options, "old.gz", "new.gz"]);
      let stdout = "", stderr = "";
      const result = await createZdiffCommand().execute({
        command: "zdiff", args: args.args, argumentValues: args, fs, cwd: "/", env: {},
        stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, expectedCode, stderr);
      assert.equal(stdout, expectedOut);
      if (expectedCode === 2) assert.match(stderr, /ambiguous option/u);
      else assert.equal(stderr, "");
    }
    assert.deepEqual(await readFuseFile(fs, "/old.gz"), new Uint8Array(old));
    assert.deepEqual(await readFuseFile(fs, "/new.gz"), new Uint8Array(next));
  } finally { await fs.destroy(); }
});

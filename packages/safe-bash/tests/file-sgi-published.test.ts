import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createFileCommand } from "../src/commands/file/index.js";

test("bundled file identifies extensionless SGI content", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/sample", Uint8Array.of(0x01, 0xda, 0, 1, 0, 3, 0, 16, 0, 12, 0, 3));
    for (const [args, expected] of [
      [[], "SGI image data\n"],
      [["--mime-type"], "application/octet-stream\n"],
    ] as const) {
      const output: string[] = [];
      const result = await createFileCommand().execute({
        command: "file", args: ["-b", ...args, "/sample"], cwd: "/", env: {}, fs,
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write(bytes) { output.push(new TextDecoder().decode(bytes)); } },
        stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
      });
      assert.equal(result.exitCode, 0);
      assert.equal(output.join(""), expected);
    }
  } finally { await fs.destroy(); }
});

import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createFileCommand } from "../src/commands/file/index.js";

test("bundled file recognizes an extensionless Sun raster image with bounded inspection", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/sample", Uint8Array.of(0x59, 0xa6, 0x6a, 0x95));
    for (const [args, expected] of [
      [[], "Sun raster image data\n"], [["--mime-type"], "application/octet-stream\n"],
    ] as const) {
      const output: Uint8Array[] = [];
      const result = await createFileCommand({ limits: { maxSniffBytes: 4 } }).execute({
        command: "file", args: ["-b", ...args, "/sample"], cwd: "/", env: {}, fs,
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write(bytes) { output.push(bytes.slice()); } },
        stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
      });
      assert.equal(result.exitCode, 0);
      assert.equal(Buffer.concat(output).toString(), expected);
    }
  } finally { await fs.destroy(); }
});

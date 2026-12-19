import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createFileCommand } from "../src/commands/file/index.js";

test("bundled file identifies extensionless Radiance headers", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/sample", Buffer.from("#?RADIANCE\nGAMMA=1\nFORMAT=32-bit_rle_rgbe\n\n-Y 12 +X 16\n\0"));
    for (const [args, expected] of [
      [[], "Radiance HDR image data\n"],
      [["--mime-type"], "image/vnd.radiance\n"],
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

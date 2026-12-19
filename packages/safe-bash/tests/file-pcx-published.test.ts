import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createFileCommand } from "../src/commands/file/index.js";

test("bundled file identifies an extensionless PCX header", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const header = new Uint8Array(69);
    header.set([10, 5, 1, 8, 0, 0, 0, 0, 15, 0, 11, 0]);
    header[65] = 3;
    header[68] = 1;
    await writeFuseFile(fs, "/sample", header);
    for (const [args, expected] of [
      [[], "PCX ver. 3.0 image data bounding box [0, 0] - [15, 11], 3 planes each of 8-bit colour, RLE compressed"],
      [["--mime-type"], "image/x-pcx"],
    ] as const) {
      const output: string[] = [];
      const result = await createFileCommand().execute({
        command: "file", args: ["-b", ...args, "/sample"], cwd: "/", env: {}, fs,
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write(bytes) { output.push(new TextDecoder().decode(bytes)); } },
        stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
      });
      assert.equal(result.exitCode, 0);
      assert.equal(output.join(""), expected + "\n");
    }
  } finally { await fs.destroy(); }
});

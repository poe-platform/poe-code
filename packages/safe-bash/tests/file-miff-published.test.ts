import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createFileCommand } from "../src/commands/file/index.js";

test("bundled file identifies extensionless MIFF files and stdin", async () => {
  const bytes = Buffer.from("id=ImageMagick version=1.0\nclass=DirectClass colors=0 matte=False\ncolumns=1 rows=1 depth=8\n\f\n:\x1a\0\0\0");
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/sample", bytes);
    for (const [args, expected] of [
      [["-b", "/sample"], "MIFF image data\n"],
      [["-b", "--mime-type", "/sample"], "image/x-miff\n"],
      [["-bi", "-"], "image/x-miff; charset=binary\n"],
    ] as const) {
      const output: Uint8Array[] = [];
      const result = await createFileCommand().execute({
        command: "file", args, cwd: "/", env: {}, fs,
        signal: new AbortController().signal, stdin: toByteSource(bytes),
        stdout: { async write(chunk) { output.push(chunk.slice()); } },
        stderr: { async write(chunk) { assert.fail(new TextDecoder().decode(chunk)); } },
      });
      assert.equal(result.exitCode, 0);
      assert.equal(Buffer.concat(output).toString(), expected);
    }
  } finally { await fs.destroy(); }
});

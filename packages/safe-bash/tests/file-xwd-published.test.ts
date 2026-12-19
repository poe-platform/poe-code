import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createFileCommand } from "../src/commands/file/index.js";

test("bundled file identifies extensionless X11 XWD headers", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const header = Buffer.alloc(101);
    [101, 7, 2, 24, 1, 1, 0, 0, 32, 0, 32, 32, 4, 4,
      0xff0000, 0xff00, 0xff, 8, 256, 0, 1, 1, 0, 0, 0]
      .forEach((value, index) => header.writeUInt32BE(value, index * 4));
    await writeFuseFile(fs, "/sample", header);
    for (const [args, expected] of [
      [[], "X-Window screen dump image data, version X11\n"],
      [["--mime-type"], "image/x-xwindowdump\n"],
    ] as const) {
      const output: Uint8Array[] = [];
      const result = await createFileCommand().execute({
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

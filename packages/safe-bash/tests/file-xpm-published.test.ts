import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createFileCommand } from "../src/commands/file/index.js";

test("bundled file identifies an extensionless XPM header", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/sample", Buffer.from('/* XPM */\nstatic char *image[] = {\n"16 12 4 1",\n'));
    for (const [args, expected] of [
      [[], "X pixmap image text, 16 x 12 x 4, 1 chars/pixel\n"],
      [["--mime-type"], "image/x-xpixmap\n"],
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

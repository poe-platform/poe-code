import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createDos2unixCommands } from "./index.js";

for (const command of createDos2unixCommands()) {
  test(`${command.name} converts UTF-16 under an ordinary UTF-8 locale`, async () => {
    const fs = createMemoryFuseFileSystem();
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    try {
      const result = await command.execute({
        command: command.name, args: ["-r"], fs, cwd: "/", env: { LANG: "en_US.UTF-8" },
        signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() { yield Buffer.from("\ufeffé😀\r\n", "utf16le"); } },
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      });
      assert.deepEqual({ ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() }, {
        exitCode: 0, stdout: Buffer.from(command.name === "dos2unix" ? "é😀\n" : "é😀\r\n"), stderr: "",
      });
    } finally { await fs.destroy(); }
  });
}

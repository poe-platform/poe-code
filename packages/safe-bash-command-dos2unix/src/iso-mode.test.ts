import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createDos2unixCommands } from "./index.js";

for (const command of createDos2unixCommands()) test(`${command.name} exposes ISO conversion through the dos2unix entry point`, async () => {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    const result = await command.execute({
      command: command.name, args: ["-850"], fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { yield command.name === "dos2unix" ? Uint8Array.of(0x9b, 13, 10) : Uint8Array.of(0xf8, 10); } },
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    });
    assert.deepEqual({ ...result, stdout: [...Buffer.concat(stdout)], stderr: Buffer.concat(stderr).toString() }, {
      exitCode: 0, stdout: command.name === "dos2unix" ? [0xf8, 10] : [0x9b, 13, 10], stderr: "",
    });
  } finally { await fs.destroy(); }
});

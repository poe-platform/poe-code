import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createUnix2dosCommand } from "./index.js";

test("the published engine converts Latin-1 to CP850 through unix2dos", async () => {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    const result = await createUnix2dosCommand().execute({
      command: "unix2dos", args: ["-850"], fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { yield Uint8Array.of(0xf8, 10); } },
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    });
    assert.deepEqual({ ...result, stdout: [...Buffer.concat(stdout)], stderr: Buffer.concat(stderr).toString() }, {
      exitCode: 0, stdout: [0x9b, 13, 10], stderr: "",
    });
  } finally { await fs.destroy(); }
});

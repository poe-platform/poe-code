import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createHostnameCommand } from "../src/commands/hostname/index.js";
import type { CommandContext } from "../src/contracts/index.js";

for (const reject of [true, false]) {
  test(`published hostname bounds text encoding with an ${reject ? "immediately rejecting" : "accepting"} sink`, async () => {
    const fs = createMemoryFuseFileSystem();
    const hostname = "a".repeat(16_383) + "😀é中".repeat(16_384);
    const chunks: Uint8Array[] = [];
    const failure = new Error("closed output");
    const context: CommandContext = {
      command: "hostname", args: [], cwd: "/", env: { HOSTNAME: hostname }, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(bytes) { chunks.push(bytes); if (reject) throw failure; } },
      stderr: { async write() { assert.fail("unexpected hostname diagnostic"); } },
    };
    try {
      const execution = async () => createHostnameCommand().execute(context);
      if (reject) {
        await assert.rejects(execution, error => error === failure);
        assert.equal(chunks.length, 1);
      } else {
        assert.equal((await execution()).exitCode, 0);
        assert.deepEqual(Buffer.concat(chunks), Buffer.from(hostname + "\n"));
      }
      assert.ok(chunks.every(chunk => chunk.byteLength <= 48 * 1024));
    } finally { await fs.destroy(); }
  });
}

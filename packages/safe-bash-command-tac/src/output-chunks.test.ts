import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createTacCommand } from "./index.js";

for (const maxChunkBytes of [1, 4, 16, 16_384]) {
  test(`tac preserves borrowed output while awaiting writes with ${maxChunkBytes}-byte chunks`, async () => {
    const input = Buffer.from("first\né😀\nlast\n");
    const expected = Buffer.from("last\né😀\nfirst\n");
    for (const file of [false, true]) {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input", input);
      const chunks: Uint8Array[] = [];
      const result = await createTacCommand({ limits: { maxChunkBytes } }).execute({
        command: "tac", args: file ? ["/input"] : [], cwd: "/", env: {}, fs,
        stdin: { async *[Symbol.asyncIterator]() {
          for (let offset = 0; offset < input.length; offset += maxChunkBytes) yield input.subarray(offset, offset + maxChunkBytes);
        } }, signal: new AbortController().signal,
        stdout: { async write(bytes) {
          const snapshot = bytes.slice();
          await Promise.resolve();
          assert.deepEqual(bytes, snapshot);
          chunks.push(snapshot);
        } },
        stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
      });
      assert.equal(result.exitCode, 0);
      assert.deepEqual(Buffer.concat(chunks), expected);
    }
  });
}

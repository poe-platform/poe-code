import test, { before } from "node:test";
import assert from "node:assert/strict";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createSoxCommand, preloadSoxWasm } from "./index.js";

before(() => preloadSoxWasm(new URL("../dist/runtime/", import.meta.url)));

const input = new Uint8Array(Buffer.from("UklGRjQAAABXQVZFZm10IBAAAAABAAIAQB8AAAB9AAAEABAAZGF0YRAAAAAAQAAQAMAAEAAAACAAIAAQ", "base64"));

for (const stop of ["memory", "execution", "cancellation"]) {
  test(`bundled SoX divide preserves output on ${stop} admission failure`, async () => {
    const fs = createMemoryFuseFileSystem();
    const controller = new AbortController();
    const reason = new Error(`divide ${stop} refused`);
    const previous = Uint8Array.of(1, 2, 3);
    let reserved = 0, inputRead = false;
    try {
      await writeFuseFile(fs, "/in.wav", input);
      await writeFuseFile(fs, "/out.wav", previous);
      await assert.rejects(async () => createSoxCommand().execute({
        command: "sox", args: ["in.wav", "out.wav", "trim", "0", "4s", "divide"],
        cwd: "/", env: {}, fs, signal: controller.signal,
        stdin: (async function* () {})(),
        stdout: { async write() { assert.fail("unexpected stdout"); } },
        stderr: { async write() {} },
        memoryBudget: { reserve(bytes) {
          assert.ok(bytes > 0);
          if (stop === "memory") throw reason;
          reserved += bytes;
          return () => { reserved -= bytes; };
        } },
        inputBudget: { maxBytes: 1024, check() {
          inputRead = true;
          if (stop === "cancellation") controller.abort(reason);
        } },
        checkBudget() {
          if (stop === "execution" && inputRead) throw reason;
        }
      }), error => error === reason);
      assert.equal(inputRead, stop !== "memory");
      assert.equal(reserved, 0);
      assert.deepEqual(await readFuseFile(fs, "/out.wav"), previous);
      assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
    } finally {
      await fs.destroy();
    }
  });
}

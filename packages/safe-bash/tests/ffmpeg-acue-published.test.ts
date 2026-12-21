import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// A clip entirely within preroll must pass before even a far-future cue.
for (const [length, preroll] of [[65, false], [257, false], [1025, false], [65, true]] as const) {
  test(`bundled acue handles ${length} stereo samples with ${preroll ? "preroll and downstream gain" : "a past cue"}`, async () => {
    const input = Buffer.alloc(length * 4);
    for (let i = 0; i < length; i++) {
      input.writeInt16LE((i % 7 - 3) * 256, i * 4);
      input.writeInt16LE((i % 11 - 5) * 128, i * 4 + 2);
    }
    const fs = createMemoryFuseFileSystem();
    let reserved = 0;
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-f", "s16le", "-ar", "44100", "-ac", "2", "-i", "/in",
          ...(preroll ? ["-filter_complex",
            "[0:a]asetnsamples=n=32:p=0,acue@start=cue=9000000000000000:preroll=2ms:buffer=1ms,volume=0.5[out]", "-map", "[out]"]
            : ["-af", "asetnsamples=n=32:p=0,acue=cue=0:preroll=0:buffer=0"]),
          "-f", "s16le", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const expected = Buffer.from(input);
      if (preroll) for (let i = 0; i < expected.length; i += 2) expected.writeInt16LE(input.readInt16LE(i) / 2, i);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}

for (const stop of ["cancel", "budget"]) {
  test(`bundled acue ${stop} interrupts a future cue and releases memory`, async () => {
    const fs = createMemoryFuseFileSystem();
    const controller = new AbortController();
    const reason = new Error(`stop acue: ${stop}`);
    let reserved = 0;
    let entered = false;
    try {
      await writeFuseFile(fs, "/in", Buffer.alloc(65 * 4));
      await writeFuseFile(fs, "/out", new TextEncoder().encode("KEEP"));
      await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-y", "-v", "info", "-f", "s16le", "-ar", "44100", "-ac", "2", "-i", "/in",
          "-af", "asetnsamples=n=32:p=0,ashowinfo,acue=cue=9000000000000000:preroll=0:buffer=0",
          "-f", "s16le", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(2000)]),
        stdin: (async function* () {})(), stdout: { async write() { assert.fail("output before cue"); } },
        stderr: { async write(bytes) {
          if (new TextDecoder().decode(bytes).includes("nb_samples:32")) {
            entered = true;
            if (stop === "cancel") controller.abort(reason);
          }
        } },
        checkBudget() { if (entered && stop === "budget") throw reason; },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      })), error => error === reason);
      assert.equal(entered, true);
      assert.equal(reserved, 0);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "KEEP");
    } finally { await fs.destroy(); }
  });
}

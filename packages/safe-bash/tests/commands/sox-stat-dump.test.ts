import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext } from "safe-bash-contracts";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createSoxCommand } from "../../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../../src/audio-ast.js";

const pcm = {
  sampleRate: 8000,
  channels: [Float64Array.of(.25, 0, -.25, .125), Float64Array.of(.5, -.25, .25, -.125)]
};
const input = encodeWav(pcm, { bitsPerSample: 16 });
// SoX 14.4.2 stat.c prints interleaved signed samples with %08lx, six per
// line, then two newlines. The shipped Wasm32 target has a 32-bit long.
const dump = "20000000 40000000 00000000 e0000000 e0000000 20000000 \n10000000 f0000000 \n\n";

for (const source of ["/in.wav", "-"]) {
  test(`bundled SoX stat -d dumps unchanged stereo samples from ${source}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.wav", input);
      let summary = "";
      for (const options of [[], ["-d"]]) {
        const errors: Uint8Array[] = [];
        let reserved = 0, peak = 0;
        const result = await createSoxCommand().execute({
          command: "sox",
          args: ["-t", "wav", source, "-b", "32", "-e", "signed-integer", "/out.wav", "stat", ...options],
          cwd: "/", env: {}, fs, signal: new AbortController().signal,
          stdin: (async function* () {
            if (source === "-") {
              yield input.subarray(0, 47);
              yield input.subarray(47);
            }
          })(),
          stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
          stderr: { async write(bytes) { errors.push(bytes.slice()); } },
          memoryBudget: { reserve(bytes) {
            reserved += bytes;
            peak = Math.max(peak, reserved);
            return () => { reserved -= bytes; };
          } }
        });
        const stderr = Buffer.concat(errors).toString();
        assert.equal(result.exitCode, 0, stderr);
        if (options.length) assert.equal(stderr, dump + summary);
        else {
          summary = stderr;
          assert.ok(summary.startsWith("Samples read:                 8\nLength (seconds):      0.000500\n"));
        }
        assert.deepEqual(decodePcm(await readFuseFile(fs, "/out.wav")), pcm);
        assert.ok(peak > 0, "Wasm memory is charged to the shared budget");
        assert.equal(reserved, 0, "shared memory is released");
      }
      assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
    } finally {
      await fs.destroy();
    }
  });
}

for (const limit of ["cpu", "memory", "output", "stderr"] as const) {
  test(`bundled SoX stat -d respects the ${limit} budget`, async () => {
    const fs = createMemoryFuseFileSystem();
    const errors: Uint8Array[] = [];
    const failure = new Error(`${limit} budget exhausted`);
    let checks = 0, reserved = 0, writes = 0;
    try {
      await writeFuseFile(fs, "/in.wav", input);
      const context: CommandContext = {
        command: "sox", args: ["/in.wav", "-n", "stat", "-d"],
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
        stderr: { async write(bytes) {
          writes++;
          if (limit === "stderr") throw failure;
          errors.push(bytes.slice());
        } },
        checkBudget() { if (limit === "cpu" && ++checks > 1) throw failure; },
        memoryBudget: { reserve(bytes) {
          if (limit === "memory") throw failure;
          reserved += bytes;
          return () => { reserved -= bytes; };
        } }
      };
      const execution = createSoxCommand({ limits: limit === "output" ? { maxOutputBytes: 1 } : {} }).execute(context);
      if (limit === "cpu" || limit === "stderr") {
        await assert.rejects(execution, error => error === failure);
        if (limit === "stderr") assert.equal(writes, 1, "stop when the stderr sink rejects a write");
      } else {
        assert.equal((await execution).exitCode, 1);
        assert.ok(Buffer.concat(errors).toString().includes(limit === "memory" ? failure.message : "output limit exceeded"));
        assert.ok(!Buffer.concat(errors).toString().includes("20000000"), "reject before emitting the dump");
      }
      assert.equal(reserved, 0, "release memory on failure");
      assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
    } finally {
      await fs.destroy();
    }
  });
}

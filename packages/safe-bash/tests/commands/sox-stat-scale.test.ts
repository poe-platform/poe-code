import test from "node:test";
import assert from "node:assert/strict";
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

for (const source of ["/in.wav", "-"]) {
  test(`bundled SoX scales statistics without changing stereo audio from ${source}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.wav", input);
      // SoX 14.4.2 stat.c divides signed 32-bit samples by the supplied scale.
      for (const [scale, maximum, minimum, mean] of [
        [1, 1073741824, -536870912, 134217728],
        [-1, 536870912, -1073741824, -134217728],
        [-2, 268435456, -536870912, -67108864]
      ] as const) {
        const errors: Uint8Array[] = [];
        let reserved = 0, peak = 0;
        const result = await createSoxCommand().execute({
          command: "sox",
          args: ["-t", "wav", source, "-b", "32", "-e", "signed-integer", "/out.wav", "stat", "-s", String(scale)],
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
        const rows = Object.fromEntries(stderr.split("\n").filter(line => line.includes(":"))
          .map(line => line.split(":").map(value => value.trim())));
        assert.equal(rows["Scaled by"], scale.toFixed(1));
        assert.equal(rows["Samples read"], "8");
        assert.equal(rows["Length (seconds)"], "0.000500");
        assert.equal(rows["Maximum amplitude"], maximum.toFixed(6));
        assert.equal(rows["Minimum amplitude"], minimum.toFixed(6));
        assert.equal(rows["Mean    amplitude"], mean.toFixed(6));
        assert.deepEqual(decodePcm(await readFuseFile(fs, "/out.wav")), pcm);
        assert.ok(peak > 0, "WASM memory is charged to the shared budget");
        assert.equal(reserved, 0, "shared memory is released");
      }
      assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
    } finally {
      await fs.destroy();
    }
  });
}

for (const limit of ["cpu", "memory", "output"] as const) {
  test(`bundled SoX stat -s -1 respects the ${limit} budget`, async () => {
    const fs = createMemoryFuseFileSystem();
    const errors: Uint8Array[] = [];
    const failure = new Error(`${limit} budget exhausted`);
    let checks = 0;
    try {
      await writeFuseFile(fs, "/in.wav", input);
      const context: CommandContext = {
        command: "sox", args: ["/in.wav", "-b", "32", "/out.wav", "stat", "-s", "-1"],
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
        stderr: { async write(bytes) { errors.push(bytes.slice()); } }
      };
      if (limit === "cpu") context.checkBudget = () => { if (++checks > 1) throw failure; };
      if (limit === "memory") context.memoryBudget = { reserve() { throw failure; } };
      const execution = createSoxCommand({ limits: limit === "output" ? { maxFileBytes: 1 } : {} }).execute(context);
      if (limit === "cpu") await assert.rejects(execution, error => error === failure);
      else {
        assert.equal((await execution).exitCode, 1);
        assert.ok(Buffer.concat(errors).toString().includes(limit === "memory" ? failure.message : "file write limit exceeded"));
      }
      assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
    } finally {
      await fs.destroy();
    }
  });
}

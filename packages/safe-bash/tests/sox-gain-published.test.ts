import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../src/audio-ast.js";
import type { CommandContext } from "safe-bash-contracts";

// SoX 14.4.2 gain.c equalizes channel peaks; -n alone uses the global peak.
const channels = [Float64Array.of(.75, -.75, .75, -.75), Float64Array.of(.5, 0, 0, 0)];
const input = encodeWav({ sampleRate: 8000, channels }, { bitsPerSample: 16 });
const normalizedPeak = (1 - 2 ** -31) * 10 ** (-3 / 20);

for (const source of ["/in.wav", "-"]) {
  test(`bundled SoX equalizes channel peaks from ${source}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.wav", input);
      for (const [args, left, right] of [
        [["0"], .75, .5],
        [["-e"], .75, .75],
        [["-en", "-3"], normalizedPeak, normalizedPeak],
        [["-n", "-3"], normalizedPeak, normalizedPeak * 2 / 3]
      ] as const) {
        const errors: Uint8Array[] = [];
        let reserved = 0;
        let peakMemory = 0;
        const result = await createSoxCommand().execute({
          command: "sox", args: ["-t", "wav", source, "-b", "32", "-e", "signed-integer", "/out.wav", "gain", ...args],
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
            peakMemory = Math.max(peakMemory, reserved);
            return () => { reserved -= bytes; };
          } }
        });
        assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
        assert.equal(Buffer.concat(errors).toString(), "");
        assert.ok(peakMemory > 0, "WASM memory is charged to the shared budget");
        assert.equal(reserved, 0, "memory is released after gain processing");
        const actual = decodePcm(await readFuseFile(fs, "/out.wav"));
        assert.equal(actual.sampleRate, 8000);
        assert.equal(actual.channels.length, 2);
        const expected = [[left, -left, left, -left], [right, 0, 0, 0]];
        for (let channel = 0; channel < 2; channel++) {
          assert.equal(actual.channels[channel]!.length, 4);
          for (let frame = 0; frame < 4; frame++) {
            assert.ok(Math.abs(actual.channels[channel]![frame]! - expected[channel]![frame]!) <= 2 ** -30,
              `gain ${args.join(" ")}, channel ${channel}, frame ${frame}`);
          }
        }
      }
      assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
    } finally {
      await fs.destroy();
    }
  });
}

for (const limit of ["cpu", "memory", "output"] as const) {
  test(`bundled SoX gain -e respects the ${limit} budget`, async () => {
    const fs = createMemoryFuseFileSystem();
    const failure = new Error(`${limit} budget exhausted`);
    const errors: Uint8Array[] = [];
    let checks = 0;
    try {
      await writeFuseFile(fs, "/in.wav", input);
      const context: CommandContext = {
        command: "sox", args: ["/in.wav", "-b", "32", "/out.wav", "gain", "-e"],
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
        stderr: { async write(bytes) { errors.push(bytes.slice()); } },
        checkBudget() { if (limit === "cpu" && ++checks > 1) throw failure; },
        memoryBudget: { reserve() {
          if (limit === "memory") throw failure;
          return () => {};
        } }
      };
      const execution = createSoxCommand({ limits: limit === "output" ? { maxFileBytes: 1 } : {} }).execute(context);
      if (limit === "cpu") await assert.rejects(async () => execution, error => error === failure);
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

import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "../src/commands/sox/index.js";

// SoX 14.4.2 wav.c retains an input bits_per_sample override; raw.c reads
// signed little-endian integers at that width. Values below are independently
// decoded from the twelve payload bytes and scaled by 2 ** (32 - width).
const samples: Record<number, number[]> = {
  16: [268435456, -1048576, 536870912, 8388608, -1069547520, -133693440],
  24: [-267386880, 536936192, 1073774592, -133644288],
  32: [-1044480, 8396800, -133644224]
};

function wav(bits: number, channels: number) {
  const bytes = Buffer.alloc(92);
  bytes.write("RIFF");
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(channels, 22);
  bytes.writeUInt32LE(8000, 24);
  bytes.writeUInt32LE(8000 * channels * bits / 8, 28);
  bytes.writeUInt16LE(channels * bits / 8, 32);
  bytes.writeUInt16LE(bits, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(48, 40);
  bytes.set(Array.from({ length: 48 }, (_, i) => [0, 16, 240, 255, 0, 32, 128, 0, 64, 192, 8, 248][i % 12]!), 44);
  return new Uint8Array(bytes);
}

function decode(data: Uint8Array) {
  const bytes = Buffer.from(data);
  let rate = 0, channels = 0, bits = 0;
  let samples: number[] = [];
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const size = bytes.readUInt32LE(offset + 4);
    const tag = bytes.toString("ascii", offset, offset + 4);
    if (tag === "fmt ") {
      channels = bytes.readUInt16LE(offset + 10);
      rate = bytes.readUInt32LE(offset + 12);
      bits = bytes.readUInt16LE(offset + 22);
    }
    if (tag === "data") samples = Array.from({ length: size / (bits / 8) }, (_, i) =>
      bytes.readIntLE(offset + 8 + i * bits / 8, bits / 8));
    offset += 8 + size + size % 2;
  }
  return { rate, channels, bits, samples };
}

async function run(input: Uint8Array, args: string[], context: Partial<CommandContext> = {}) {
  const fs = createMemoryFuseFileSystem();
  const previous = Uint8Array.of(1, 2, 3);
  const errors: Uint8Array[] = [];
  try {
    await writeFuseFile(fs, "/in.wav", input);
    await writeFuseFile(fs, "/out.wav", previous);
    const result = await createSoxCommand().execute({
      command: "sox", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(5000),
      stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(bytes) { errors.push(bytes.slice()); } }, ...context
    });
    const bytes = result.exitCode ? undefined : await readFuseFile(fs, "/out.wav");
    return { ...result, bytes, stderr: Buffer.concat(errors).toString() };
  } catch (error) {
    assert.deepEqual(await readFuseFile(fs, "/out.wav"), previous);
    throw error;
  } finally {
    assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
    await fs.destroy();
  }
}

test("bundled SoX reinterprets PCM WAV input widths and retains matching-width controls", async () => {
  for (const channels of [1, 2]) for (const header of [16, 24, 32]) for (const bits of [16, 24, 32]) {
    const result = await run(wav(header, channels), ["-b", String(bits), "/in.wav", "-b", "32", "/out.wav"]);
    assert.equal(result.exitCode, 0, `${header} -> ${bits}, ${channels} channels: ${result.stderr}`);
    assert.deepEqual(decode(result.bytes!), {
      rate: 8000, channels, bits: 32, samples: Array.from({ length: 4 }, () => samples[bits]!).flat()
    });
    assert.equal(decode(result.bytes!).samples.length / channels, 48 / (bits / 8 * channels));
  }
});

test("bundled SoX keeps input width interpretation separate from output precision", async () => {
  const input = wav(16, 1);
  for (const args of [
    ["/in.wav", "-b", "32", "/out.wav"],
    ["-b", "32", "/in.wav", "-b", "16", "/out.wav"],
    ["-b", "24", "/in.wav", "/out.wav"]
  ]) {
    const result = await run(input, ["-D", ...args]);
    assert.equal(result.exitCode, 0, result.stderr);
    const expected = args[0] === "/in.wav"
      ? { bits: 32, samples: samples[16]! }
      : args[1] === "32"
        ? { bits: 16, samples: [-16, 128, -2039] }
        : { bits: 24, samples: samples[24]!.map(value => value / 256) };
    assert.deepEqual(decode(result.bytes!), {
      rate: 8000, channels: 1, bits: expected.bits,
      samples: Array.from({ length: 4 }, () => expected.samples).flat()
    });
  }
});

test("bundled SoX rejects unsupported input widths", async () => {
  for (const bits of [0, 12, 64]) {
    const result = await run(wav(16, 1), ["-b", String(bits), "/in.wav", "-b", "32", "/out.wav"]);
    assert.notEqual(result.exitCode, 0, result.stderr);
    assert.ok(result.stderr.includes("sox FAIL"), result.stderr);
  }
});

for (const stop of ["memory", "execution", "cancellation"]) {
  test(`bundled SoX width overrides preserve ${stop} admission`, async () => {
    const reason = new Error(`width ${stop} refused`);
    const controller = new AbortController();
    let reserved = 0, inputRead = false;
    await assert.rejects(run(wav(32, 2), ["-b", "16", "/in.wav", "-b", "32", "/out.wav"], {
      signal: controller.signal,
      memoryBudget: { reserve(bytes) {
        if (stop === "memory") throw reason;
        reserved += bytes;
        return () => { reserved -= bytes; };
      } },
      inputBudget: { maxBytes: 1024, check() {
        inputRead = true;
        if (stop === "cancellation") controller.abort(reason);
      } },
      checkBudget() { if (stop === "execution" && inputRead) throw reason; }
    }), error => error === reason);
    assert.equal(reserved, 0);
    assert.equal(inputRead, stop !== "memory");
  });
}

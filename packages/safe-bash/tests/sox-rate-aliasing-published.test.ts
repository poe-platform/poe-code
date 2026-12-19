import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";

function wav(samples: number[], channels = 1, bits = 16) {
  const width = bits / 8;
  const bytes = Buffer.alloc(44 + samples.length * width);
  bytes.write("RIFF");
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(channels, 22);
  bytes.writeUInt32LE(8000, 24);
  bytes.writeUInt32LE(8000 * channels * width, 28);
  bytes.writeUInt16LE(channels * width, 32);
  bytes.writeUInt16LE(bits, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(samples.length * width, 40);
  samples.forEach((sample, index) => bytes.writeIntLE(sample, 44 + index * width, width));
  return bytes;
}

function decode(data: Uint8Array) {
  const bytes = Buffer.from(data);
  assert.equal(bytes.toString("ascii", 0, 4), "RIFF");
  assert.equal(bytes.toString("ascii", 8, 12), "WAVE");
  let rate = 0, channels = 0, bits = 0;
  let samples: number[] = [];
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const size = bytes.readUInt32LE(offset + 4);
    const tag = bytes.toString("ascii", offset, offset + 4);
    if (tag === "fmt ") {
      const format = bytes.readUInt16LE(offset + 8);
      assert.equal(format === 0xfffe ? bytes.readUInt16LE(offset + 32) : format, 1);
      channels = bytes.readUInt16LE(offset + 10);
      rate = bytes.readUInt32LE(offset + 12);
      bits = bytes.readUInt16LE(offset + 22);
    }
    if (tag === "data") {
      const width = bits / 8;
      samples = Array.from({ length: size / width }, (_, index) => bytes.readIntLE(offset + 8 + index * width, width));
    }
    offset += 8 + size + size % 2;
  }
  return { rate, channels, bits, samples };
}

async function run(input: Uint8Array, options: string[], rate: number, noDither = false) {
  const fs = createMemoryFuseFileSystem();
  const previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/in.wav", input);
    await writeFuseFile(fs, "/out.wav", previous);
    const errors: Uint8Array[] = [];
    const result = await createSoxCommand().execute({
      command: "sox", args: [...(noDither ? ["-D"] : []), "/in.wav", "/out.wav", "rate", ...options, String(rate)],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(5000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { errors.push(bytes.slice()); } }
    });
    const bytes = await readFuseFile(fs, "/out.wav");
    assert.deepEqual(await readFuseFile(fs, "/in.wav"), new Uint8Array(input));
    if (result.exitCode) assert.deepEqual(bytes, previous);
    return { ...result, bytes, stderr: Buffer.concat(errors).toString() };
  } finally { await fs.destroy(); }
}

test("bundled SoX aliasing override preserves equal-rate PCM16 exactly", async () => {
  const samples = Array.from({ length: 48 }, (_, index) => [-8192, -4096, 0, 4096, 8192, 0][index % 6]!);
  const result = await run(wav(samples), ["-a"], 8000);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(decode(result.bytes), { rate: 8000, channels: 1, bits: 16, samples });
});

test("bundled SoX aliasing override doubles stereo PCM32 silence with the exact frame count", async () => {
  const result = await run(wav(Array(64 * 2).fill(0), 2, 32), ["-a"], 16000);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(decode(result.bytes), { rate: 16000, channels: 2, bits: 32, samples: Array(128 * 2).fill(0) });
});

// Recorded SoX 14.4.2 PCM16 impulse, -D, from the command's
// extended-effects-reference.json: 512 frames at 8 kHz, sample 256 = 12000.
// The five samples surrounding the output peak distinguish -a from the default.
for (const [options, expected] of [
  [[], [-255, 258, 5741, 258, -255]],
  [["-a"], [-108, 109, 5891, 109, -108]],
  [["-ha"], [-108, 109, 5891, 109, -108]],
  [["-b", "90", "-a"], [-211, 216, 5782, 216, -211]]
] as const) {
  test(`bundled SoX matches the recorded nonzero rate response for ${options.join(" ") || "default"}`, async () => {
    const result = await run(wav(Array.from({ length: 512 }, (_, index) => index === 256 ? 12000 : 0)), [...options], 4000, true);
    assert.equal(result.exitCode, 0, result.stderr);
    const pcm = decode(result.bytes);
    assert.equal(pcm.rate, 4000);
    assert.equal(pcm.samples.length, 256);
    assert.deepEqual(pcm.samples.slice(126, 131), expected);
  });
}

for (const options of [["-qa"], ["-la"], ["-a", "-b", "84"], ["-a", "-b", "100"], ["-a", "-b", "invalid"]]) {
  test(`bundled SoX rejects invalid aliasing options ${options.join(" ")} before replacing output`, async () => {
    const result = await run(wav([8192, -8192]), options, 8000);
    assert.equal(result.exitCode, 1, result.stderr);
    assert.match(result.stderr, /rate/);
  });
}

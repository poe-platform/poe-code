import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";

// SoX 14.4.2 raw.c uses SOX_SAMPLE_TO_FLOAT_32BIT from sox.h:
// round PCM32 to a 128-unit grid, with ties toward positive infinity.
// Float64 and signed PCM32 output retain the original low-order bits.
const samples = [-129, -128, -127, -65, -64, -63, 0, 63, 64, 65, 127, 128, 129];
const rounded = [-128, -128, -128, -128, 0, 0, 0, 0, 128, 128, 128, 128, 128];

function wav(channels: number, bits = 32, floating = false) {
  const formatSize = floating ? 18 : 16;
  const bytes = Buffer.alloc(28 + formatSize + samples.length * channels * bits / 8);
  bytes.write("RIFF"); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(formatSize, 16); bytes.writeUInt16LE(floating ? 3 : 1, 20);
  bytes.writeUInt16LE(channels, 22); bytes.writeUInt32LE(8000, 24);
  bytes.writeUInt32LE(8000 * channels * bits / 8, 28);
  bytes.writeUInt16LE(channels * bits / 8, 32); bytes.writeUInt16LE(bits, 34);
  bytes.write("data", 20 + formatSize); bytes.writeUInt32LE(bytes.length - 28 - formatSize, 24 + formatSize);
  samples.forEach((sample, frame) => {
    for (let channel = 0; channel < channels; channel++) {
      const offset = 28 + formatSize + (frame * channels + channel) * bits / 8;
      if (!floating) bytes.writeInt32LE(sample, offset);
      else if (bits === 32) bytes.writeFloatLE(sample / 2 ** 31, offset);
      else bytes.writeDoubleLE(sample / 2 ** 31, offset);
    }
  });
  return new Uint8Array(bytes);
}

async function convert(input: Uint8Array, args: string[], channels: number, bits: number, floating: boolean, expected: number[]) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.wav", input);
    const errors: Uint8Array[] = [];
    const result = await createSoxCommand().execute({
      command: "sox", args: ["/in.wav", ...args], cwd: "/", env: {}, fs,
      signal: AbortSignal.timeout(5000), stdin: (async function* () {})(),
      stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(bytes) { errors.push(bytes.slice()); } }
    });
    const label = args.join(" ");
    assert.equal(result.exitCode, 0, `${label}: ${Buffer.concat(errors).toString()}`);
    assert.equal(Buffer.concat(errors).toString(), "", label);
    const output = Buffer.from(await readFuseFile(fs, "/out.wav"));
    assert.equal(output.toString("ascii", 0, 4), "RIFF");
    assert.equal(output.readUInt32LE(4), output.length - 8);
    assert.equal(output.toString("ascii", 8, 12), "WAVE");
    const chunks = new Map<string, Buffer>();
    for (let offset = 12; offset + 8 <= output.length;) {
      const size = output.readUInt32LE(offset + 4);
      assert.ok(offset + 8 + size <= output.length);
      chunks.set(output.toString("ascii", offset, offset + 4), output.subarray(offset + 8, offset + 8 + size));
      offset += 8 + size + size % 2;
    }
    const format = chunks.get("fmt ")!;
    // More than two channels use WAVE_FORMAT_EXTENSIBLE, whose subtype is at byte 24.
    assert.equal(format.readUInt16LE(format.readUInt16LE(0) === 0xfffe ? 24 : 0), floating ? 3 : 1, label);
    assert.equal(format.readUInt16LE(2), channels, label);
    assert.equal(format.readUInt32LE(4), 8000, label);
    assert.equal(format.readUInt16LE(14), bits, label);
    const payload = Buffer.alloc(expected.length * channels * bits / 8);
    expected.forEach((sample, frame) => {
      for (let channel = 0; channel < channels; channel++) {
        const offset = (frame * channels + channel) * bits / 8;
        if (!floating) payload.writeInt32LE(sample, offset);
        else if (bits === 32) payload.writeFloatLE(sample / 2 ** 31, offset);
        else payload.writeDoubleLE(sample / 2 ** 31, offset);
      }
    });
    assert.deepEqual(chunks.get("data"), payload, label);
    assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
  } finally { await fs.destroy(); }
}

for (const { bits, floating, expected } of [
  { bits: 32, floating: true, expected: rounded },
  { bits: 32, floating: false, expected: samples },
  { bits: 64, floating: true, expected: samples }
]) {
  test(`bundled SoX exports exact ${floating ? "float" : "signed"}${bits} channel samples`, async () => {
    for (const [inputChannels, outputChannels] of [[1, 1], [1, 3], [2, 2], [2, 1]] as const) {
      const input = wav(inputChannels);
      const format = ["-b", String(bits), "-e", floating ? "floating-point" : "signed-integer"];
      for (const args of [
        [...format, "/out.wav", "channels", String(outputChannels)],
        [...format, "-c", String(outputChannels), "/out.wav"]
      ]) await convert(input, args, outputChannels, bits, floating, expected);
    }
  });
}

test("bundled SoX inherits floating WAV precision and honors an explicit float32 override", async () => {
  for (const bits of [32, 64] as const) {
    const input = wav(1, bits, true);
    await convert(input, ["/out.wav", "channels", "1"], 1, bits, true, bits === 32 ? rounded : samples);
    if (bits === 64) await convert(input, ["-b", "32", "-e", "floating-point", "/out.wav"], 1, 32, true, rounded);
  }
});

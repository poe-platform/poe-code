import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";

// SoX 14.4.2 sox.c encodings / util.c lsx_find_enum_text: case-insensitive
// exact or unique-prefix matches; "u" also matches u-law and is ambiguous.
for (const { bits, format, inputName, outputName, samples } of [
  { bits: 16, format: 1, inputName: "SIGNED-INTEGER", outputName: "s", samples: [-8192, -4096, 0, 4096, 8192, 0] },
  { bits: 8, format: 1, inputName: "UNSIGNED-INTEGER", outputName: "un", samples: [64, 96, 128, 160, 192, 128] },
  { bits: 32, format: 3, inputName: "FLOATING-POINT", outputName: "f", samples: [-0.25, -0.125, 0, 0.125, 0.25, 0] }
]) {
  test(`bundled SoX resolves ${bits}-bit WAV encoding names in both file positions`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      // Construct the RIFF fixture independently of the command's codecs.
      const payload = Buffer.alloc(24 * bits / 8);
      for (let frame = 0; frame < 24; frame++) {
        const value = samples[frame % samples.length]!;
        if (bits === 8) payload.writeUInt8(value, frame);
        else if (bits === 16) payload.writeInt16LE(value, frame * 2);
        else payload.writeFloatLE(value, frame * 4);
      }
      const formatSize = format === 3 ? 18 : 16;
      const input = Buffer.alloc(28 + formatSize + payload.length);
      input.write("RIFF"); input.writeUInt32LE(input.length - 8, 4); input.write("WAVEfmt ", 8);
      input.writeUInt32LE(formatSize, 16); input.writeUInt16LE(format, 20); input.writeUInt16LE(1, 22);
      input.writeUInt32LE(8000, 24); input.writeUInt32LE(8000 * bits / 8, 28);
      input.writeUInt16LE(bits / 8, 32); input.writeUInt16LE(bits, 34);
      input.write("data", 20 + formatSize);
      input.writeUInt32LE(payload.length, 24 + formatSize); payload.copy(input, 28 + formatSize);
      await writeFuseFile(fs, "/in.wav", input);
      for (const args of [["-e", inputName, "/in.wav", "/out.wav"], ["/in.wav", "-e", outputName, "/out.wav"]]) {
        const errors: Uint8Array[] = [];
        const result = await createSoxCommand().execute({
          command: "sox", args, cwd: "/", env: {}, fs, signal: AbortSignal.timeout(5000),
          stdin: (async function* () {})(),
          stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
          stderr: { async write(bytes) { errors.push(bytes.slice()); } }
        });
        const label = JSON.stringify(args);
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
        assert.deepEqual(chunks.get("fmt ")?.subarray(0, 16), input.subarray(20, 36), label);
        assert.deepEqual(chunks.get("data"), payload, label);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.wav")), input);
    } finally { await fs.destroy(); }
  });
}

test("bundled SoX rejects empty, ambiguous and invalid encoding names before writing output", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const previous = Uint8Array.of(1, 2, 3);
    await writeFuseFile(fs, "/out.wav", previous);
    for (const name of ["", "u", "floats"]) {
      for (const args of [["-e", name, "-n", "/out.wav"], ["-n", "-e", name, "/out.wav"]]) {
        const errors: Uint8Array[] = [];
        const result = await createSoxCommand().execute({
          command: "sox", args, cwd: "/", env: {}, fs, signal: AbortSignal.timeout(5000),
          stdin: (async function* () {})(),
          stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
          stderr: { async write(bytes) { errors.push(bytes.slice()); } }
        });
        assert.notEqual(result.exitCode, 0, JSON.stringify(args));
        assert.ok(Buffer.concat(errors).toString().includes("--encoding"));
        assert.deepEqual(await readFuseFile(fs, "/out.wav"), previous);
      }
    }
  } finally { await fs.destroy(); }
});

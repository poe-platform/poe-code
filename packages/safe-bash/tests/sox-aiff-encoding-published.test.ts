import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { soxCommands } from "../src/commands/sox/index.js";

// SoX 14.4.2: explicit AIFF rejects floating encoding and falls back to PCM32;
// explicit AIFC retains fl32/fl64. Dyadic stereo samples avoid rounding ambiguity.
const samples = [-0.75, -0.5, -0.25, 0, 0.25, 0.5, 0.75, 0.125].flatMap(value => [value, -value]);
const input = Buffer.alloc(44 + samples.length * 4);
input.write("RIFF"); input.writeUInt32LE(input.length - 8, 4); input.write("WAVEfmt ", 8);
input.writeUInt32LE(16, 16); input.writeUInt16LE(1, 20); input.writeUInt16LE(2, 22);
input.writeUInt32LE(8000, 24); input.writeUInt32LE(64000, 28);
input.writeUInt16LE(8, 32); input.writeUInt16LE(32, 34);
input.write("data", 36); input.writeUInt32LE(samples.length * 4, 40);
samples.forEach((sample, index) => input.writeInt32LE(sample * 2 ** 31, 44 + index * 4));

function inspect(output: Buffer, type: string, bits: number) {
  assert.equal(output.toString("ascii", 0, 4), "FORM");
  assert.equal(output.readUInt32BE(4), output.length - 8);
  assert.equal(output.toString("ascii", 8, 12), type.toUpperCase());
  const chunks = new Map<string, Buffer>();
  let offset = 12;
  while (offset < output.length) {
    const size = output.readUInt32BE(offset + 4);
    const end = offset + 8 + size;
    assert.ok(end + size % 2 <= output.length);
    chunks.set(output.toString("ascii", offset, offset + 4), output.subarray(offset + 8, end));
    offset = end + size % 2;
  }
  assert.equal(offset, output.length);
  const comm = chunks.get("COMM")!;
  assert.equal(comm.readUInt16BE(0), 2);
  assert.equal(comm.readUInt32BE(2), 8);
  assert.equal(comm.readUInt16BE(6), bits);
  assert.equal(comm.subarray(8, 18).toString("hex"), "400bfa00000000000000"); // 8000 Hz
  if (type === "aiff") assert.equal(comm.length, 18);
  else assert.equal(comm.toString("ascii", 18, 22), `fl${bits}`);
  const sound = chunks.get("SSND")!;
  assert.equal(sound.readUInt32BE(0), 0);
  assert.equal(sound.readUInt32BE(4), 0);
  const expected = Buffer.alloc(samples.length * bits / 8);
  samples.forEach((sample, index) => {
    const at = index * bits / 8;
    if (type === "aiff") expected.writeInt32BE(sample * 2 ** 31, at);
    else if (bits === 32) expected.writeFloatBE(sample || 0, at);
    else expected.writeDoubleBE(sample || 0, at);
  });
  assert.deepEqual(sound.subarray(8), expected);
}

for (const type of ["aiff", "aifc"]) {
  for (const bits of [32, 64]) {
    test(`bundled SoX preserves explicit ${type} for floating ${bits}-bit requests`, async t => {
      const fs = createMemoryFuseFileSystem();
      const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
      t.after(async () => { await shell.dispose(); await fs.destroy(); });
      await writeFuseFile(fs, "/in.wav", input);
      const result = await shell.exec(`sox -D /in.wav -t ${type} -e floating-point -b ${bits} /out.aiff`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, type === "aifc" ? "" :
        "sox WARN formats: aiff can't encode Floating Point PCM\n" +
        (bits === 64 ? "sox WARN formats: aiff can't encode to 64-bit\n" : ""));
      inspect(Buffer.from(await readFuseFile(fs, "/out.aiff")), type, type === "aiff" ? 32 : bits);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.wav")), input);
    });
  }
}

test("bundled SoX AIFF fallback obeys input, output and operation limits", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in.wav", input);
  for (const limits of [{ maxInputBytes: input.length - 1 }, { maxOutputBytes: 32 }, { maxFileBytes: 32 }, { maxOperations: 1 }]) {
    const shell = new Shell({ fs, cwd: "/" }).use(soxCommands({ limits }));
    try {
      const output = "maxOutputBytes" in limits ? "-" : "/limited.aiff";
      const result = await shell.exec(`sox -V1 -D /in.wav -t aiff -e floating-point -b 64 ${output}`);
      assert.notEqual(result.exitCode, 0);
      assert.ok(result.stderr.includes("limit exceeded"), result.stderr);
      assert.equal(result.stdout, "");
      if ("maxFileBytes" in limits)
        assert.ok((await readFuseFile(fs, output)).length <= limits.maxFileBytes!);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.wav")), input);
    } finally { await shell.dispose(); }
  }
});

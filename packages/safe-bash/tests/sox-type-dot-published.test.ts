import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";

// SoX 14.4.2 sox.c strips exactly one optional leading dot from -t's value.
test("bundled SoX accepts .wav in either file position and for extensionless output", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    // Construct PCM16 RIFF independently of the command's audio codecs.
    const input = Buffer.alloc(44 + 24 * 2);
    input.write("RIFF"); input.writeUInt32LE(input.length - 8, 4); input.write("WAVEfmt ", 8);
    input.writeUInt32LE(16, 16); input.writeUInt16LE(1, 20); input.writeUInt16LE(1, 22);
    input.writeUInt32LE(8000, 24); input.writeUInt32LE(16000, 28);
    input.writeUInt16LE(2, 32); input.writeUInt16LE(16, 34);
    input.write("data", 36); input.writeUInt32LE(48, 40);
    const samples = [-8192, -4096, 0, 4096, 8192, 0];
    for (let frame = 0; frame < 24; frame++) input.writeInt16LE(samples[frame % 6]!, 44 + frame * 2);
    await writeFuseFile(fs, "/in.wav", input);
    for (const type of ["wav", ".wav"]) {
      for (const args of [
        ["-t", type, "/in.wav", "/out.wav"],
        ["/in.wav", "-t", type, "/out.wav"],
        ["/in.wav", "-t", type, "/out"]
      ]) {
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
        // Exact RIFF headers and all 24 signed samples must survive the copy.
        assert.deepEqual(Buffer.from(await readFuseFile(fs, args.at(-1)!)), input, label);
      }
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.wav")), input);
  } finally { await fs.destroy(); }
});

test("bundled SoX rejects unsupported types and strips only one dot", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const previous = Uint8Array.of(1, 2, 3);
    await writeFuseFile(fs, "/out.wav", previous);
    for (const type of ["unsupported", ".unsupported", "..wav", "."]) {
      for (const args of [
        ["-t", type, "/in.wav", "/out.wav"],
        ["-n", "-t", type, "/out.wav"]
      ]) {
        const errors: Uint8Array[] = [];
        const result = await createSoxCommand().execute({
          command: "sox", args, cwd: "/", env: {}, fs, signal: AbortSignal.timeout(5000),
          stdin: (async function* () {})(),
          stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
          stderr: { async write(bytes) { errors.push(bytes.slice()); } }
        });
        const label = JSON.stringify(args);
        assert.notEqual(result.exitCode, 0, label);
        assert.ok(Buffer.concat(errors).toString().includes("no handler for given file type"), label);
        assert.deepEqual(await readFuseFile(fs, "/out.wav"), previous, label);
      }
    }
  } finally { await fs.destroy(); }
});

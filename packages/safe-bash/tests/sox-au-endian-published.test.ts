import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { soxCommands } from "../src/commands/sox/index.js";
import { encodeWav } from "../src/audio-ast.js";

// Independently authored DEC AU, verified with SoX 14.4.2: offset 28,
// 16 payload bytes, signed PCM16, 8000 Hz, mono, four annotation bytes.
const pcm = Buffer.from("3412bbdc560498f8563499ba780666f7", "hex");
const decAu = Buffer.from(
  "0064732e1c0000001000000003000000401f00000100000000000000" + pcm.toString("hex"), "hex");
const samples = [4660, -9029, 1110, -1896, 13398, -17767, 1656, -2202];
const wav = encodeWav({ sampleRate: 8000, channels: [Float64Array.from(samples, sample => sample / 32768)] },
  { bitsPerSample: 16 });
const rawOutput = "-t raw -e signed-integer -b 16 -L";

test("bundled SoX detects DEC AU byte order from magic despite input endian flags", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/in.audio", decAu);
  for (const flags of ["", "-L", "-B", "-x"]) {
    const result = await shell.exec(`sox -D ${flags} /in.audio ${rawOutput} /out.raw`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), pcm, flags);
  }
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.audio")), decAu);
});

test("bundled SoX writes DEC AU for -L/-x and ordinary AU by default or with -B", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/in.wav", wav);
  for (const flags of ["", "-B", "-L", "-x"]) {
    const little = flags === "-L" || flags === "-x";
    const result = await shell.exec(`sox -D /in.wav -t au -e signed-integer -b 16 ${flags} /out.au`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out.au"));
    assert.equal(output.subarray(0, 4).toString("hex"), little ? "0064732e" : "2e736e64");
    const view = new DataView(output.buffer, output.byteOffset, output.byteLength);
    const offset = view.getUint32(4, little);
    assert.ok(offset >= 24 && offset <= output.length);
    assert.deepEqual([8, 12, 16, 20].map(at => view.getUint32(at, little)), [pcm.length, 3, 8000, 1]);
    assert.deepEqual(output.subarray(offset), little ? pcm : Buffer.from(pcm).swap16());
    const roundtrip = await shell.exec(`sox -D /out.au ${rawOutput} /roundtrip.raw`);
    assert.equal(roundtrip.exitCode, 0, roundtrip.stderr);
    assert.equal(roundtrip.stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/roundtrip.raw")), pcm);
  }
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.wav")), Buffer.from(wav));
});

test("bundled SoX DEC AU obeys input, output and operation limits", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in.audio", decAu);
  for (const limits of [{ maxInputBytes: decAu.length - 1 }, { maxOutputBytes: pcm.length - 1 }, { maxOperations: 1 }]) {
    const shell = new Shell({ fs, cwd: "/" }).use(soxCommands({ limits }));
    try {
      const result = await shell.exec(`sox -D /in.audio ${rawOutput} -`);
      assert.notEqual(result.exitCode, 0);
      assert.ok(result.stderr.includes("limit exceeded"), result.stderr);
      assert.equal(result.stdout, "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.audio")), decAu);
    } finally { await shell.dispose(); }
  }
});

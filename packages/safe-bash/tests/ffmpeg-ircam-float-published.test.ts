import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-ircam-float.json" with { type: "json" };

test("bundled FFmpeg encodes and copies all 257 stereo float32 IRCAM frames", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const pcm = Buffer.from(fixture.pcm16Hex, "hex");
  const independent = Buffer.concat([
    Buffer.from(fixture.headerHex, "hex"), Buffer.alloc(1008), Buffer.from(fixture.float32Hex, "hex")
  ]);
  await writeFuseFile(fs, "/pcm", pcm);
  await writeFuseFile(fs, "/independent", independent);
  for (const [input, codec, output] of [
    ["-f s16le -ar 16000 -ac 2 -i /pcm", "pcm_f32le", "/encoded"],
    ["-i /independent", "copy", "/copied"]
  ] as const) {
    const result = await shell.exec(`ffmpeg -v error -y ${input} -c:a ${codec} -f ircam ${output}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    // Byte equality to an independently decoded reference also checks the
    // float32 encoding tag, sample rate, channel count and every sample.
    assert.deepEqual(Buffer.from(await readFuseFile(fs, output)), independent);
    const decoded = await shell.exec(`ffmpeg -v error -y -i ${output} -c:a pcm_s16le -f s16le /decoded`);
    assert.equal(decoded.exitCode, 0, decoded.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/decoded")), pcm);
  }
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/independent")), independent);
});

test("bundled IRCAM retains PCM16 and companded stream-copy payloads", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  for (const [format, encoding] of [["s16le", 2], ["mulaw", 0x20001], ["alaw", 0x10001]] as const) {
    const payload = format === "s16le" ? Buffer.from(fixture.pcm16Hex, "hex")
      : Buffer.from(Array.from({ length: 256 }, (_, i) => i));
    await writeFuseFile(fs, "/raw", payload);
    const encoded = await shell.exec(`ffmpeg -v error -y -f ${format} -ar 16000 -ac 2 -i /raw -c:a ${format === "s16le" ? "pcm_s16le" : "copy"} -f ircam /encoded`);
    assert.equal(encoded.exitCode, 0, encoded.stderr);
    const output = Buffer.from(await readFuseFile(fs, "/encoded"));
    assert.equal(output.readUInt32LE(0), 0x0001a364);
    assert.equal(output.readFloatLE(4), 16000);
    assert.equal(output.readUInt32LE(8), 2);
    assert.equal(output.readUInt32LE(12), encoding);
    assert.deepEqual(output.subarray(1024), payload);
    const copied = await shell.exec("ffmpeg -v error -y -i /encoded -c:a copy -f ircam /copied");
    assert.equal(copied.exitCode, 0, copied.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/copied")), output);
  }
});

test("bundled float32 IRCAM retains the output byte limit", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands({ limits: { maxOutputBytes: 3079 } }));
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/pcm", Buffer.from(fixture.pcm16Hex, "hex"));
  const result = await shell.exec("ffmpeg -v error -y -f s16le -ar 16000 -ac 2 -i /pcm -c:a pcm_f32le -f ircam pipe:1");
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /output limit exceeded/);
  assert.ok(Buffer.byteLength(result.stdout) <= 3079);
});

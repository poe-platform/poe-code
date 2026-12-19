import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-vidc.json" with { type: "json" };

for (const [encoding, options, expected] of [
  ["VIDC", "-f vidc", fixture.vidcHex],
  ["mu-law", "-f mulaw", fixture.mulawHex]
] as const) {
  test(`bundled FFmpeg encodes intermediate PCM amplitudes as ${encoding}`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    await writeFuseFile(fs, "/in", Buffer.from(fixture.pcm16Hex, "hex"));
    const result = await shell.exec(`ffmpeg -v error -y -f s16le -ar 8000 -ac 1 -i /in ${options} /out`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(expected, "hex"));
  });
}

test("bundled VIDC and mu-law retain the five-sample PCM control", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/in", Buffer.from("0080ffff00000100ff7f", "hex"));
  // These five samples coincide in both tables; intermediate amplitudes above do not.
  for (const format of ["vidc", "mulaw"]) {
    const result = await shell.exec(`ffmpeg -v error -y -f s16le -ar 8000 -ac 1 -i /in -f ${format} /out`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from("007effff80", "hex"));
  }
});

test("bundled FFmpeg retains independent VIDC decoding and raw packet copy", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  // Independently decoded by FFmpeg 7.0.2, retained from the raw VIDC input test.
  const input = Buffer.from("00010f1040557f8081aad5feff", "hex");
  await writeFuseFile(fs, "/in", input);
  for (const [options, expected] of [
    ["-f s16le", Buffer.from("00000000c8ff40008c0134fda4f8bc0744f8fc1484cb7c7d8482", "hex")],
    ["-c:a copy -f vidc", input]
  ] as const) {
    const result = await shell.exec(`ffmpeg -v error -y -f vidc -ar 8000 -ac 1 -i /in ${options} /out`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
  }
});

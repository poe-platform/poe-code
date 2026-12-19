import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

async function render(input: Buffer, format: string, channels: number, graph = false) {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    await writeFuseFile(fs, "/in", input);
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-v", "error", "-y", "-f", format, "-ar", "48000", "-ac", String(channels), "-i", "/in",
        ...(graph ? ["-filter_complex", "[0:a]surround[out]", "-map", "[out]"] : ["-af", "surround"]),
        "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    return Buffer.from(await readFuseFile(fs, "/out"));
  } finally {
    await fs.destroy();
  }
}

for (const frames of [257, 4099]) {
  test(`bundled surround negotiates ${frames} mono frames to stereo before producing 5.1`, async () => {
    const mono = Buffer.alloc(frames * 2);
    const stereo = Buffer.alloc(frames * 2 * 4);
    for (let i = 0; i < frames; i++) {
      const sample = Math.round(11000 * Math.sin(2 * Math.PI * 220 * i / 48000)
        * (0.2 + 0.8 * (Math.floor(i / 127) % 3) / 2));
      mono.writeInt16LE(sample, i * 2);
      // swresample's float mono-to-stereo matrix applies sqrt(1/2) to each side.
      const mixed = Math.fround(sample / 32768 * Math.fround(Math.SQRT1_2));
      stereo.writeFloatLE(mixed, i * 8);
      stereo.writeFloatLE(mixed, i * 8 + 4);
    }
    const direct = await render(mono, "s16le", 1);
    assert.equal(direct.length, frames * 6 * 2);
    if (frames === 4099) assert.ok(direct.some(byte => byte !== 0));
    assert.deepEqual(direct, await render(stereo, "f32le", 2));
    assert.deepEqual(await render(mono, "s16le", 1, true), direct);
  });

  test(`bundled surround preserves stereo admission for ${frames} frames`, async () => {
    const input = Buffer.alloc(frames * 4);
    for (let i = 0; i < frames; i++) {
      for (let channel = 0; channel < 2; channel++) {
        const sample = Math.round(11000 * Math.sin(2 * Math.PI * (220 + channel * 110) * i / 48000)
          * (0.2 + 0.8 * (Math.floor(i / 127) % 3) / 2));
        input.writeInt16LE(sample, (i * 2 + channel) * 2);
      }
    }
    const direct = await render(input, "s16le", 2);
    assert.equal(direct.length, frames * 6 * 2);
    assert.ok(direct.some(byte => byte !== 0));
    assert.deepEqual(await render(input, "s16le", 2, true), direct);
  });
}

import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeWav } from "@poe-code/audio-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg resolves absolute video codec indexes and option order", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    await writeFuseFile(fs, "/in", Uint8Array.from({ length: 16 }, (_, i) => i));
    const input = "ffmpeg -v error -y -f rawvideo -pixel_format gray -video_size 4x4 -framerate 6 -i /in";
    const control = await shell.exec(`${input} -c:v png -f image2pipe /control`);
    assert.equal(control.exitCode, 0, control.stderr);
    const png = await readFuseFile(fs, "/control");
    assert.equal(Buffer.from(png.subarray(0, 8)).toString("hex"), "89504e470d0a1a0a");
    for (const options of ["-c:0 png", "-codec:0 png", "-c mjpeg -c:0 png", "-c:0 mjpeg -c:v png"]) {
      const result = await shell.exec(`${input} ${options} -f image2pipe /out`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(await readFuseFile(fs, "/out"), png);
    }
    const unmatched = await shell.exec(`${input} -c:1 png -f image2pipe /out`);
    assert.equal(unmatched.exitCode, 0, unmatched.stderr);
    assert.equal(Buffer.from((await readFuseFile(fs, "/out")).subarray(0, 2)).toString("hex"), "ffd8");
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

test("bundled ffmpeg leaves unmatched absolute WAV codec indexes at the default", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    await writeFuseFile(fs, "/in.wav", encodeWav({ sampleRate: 8000,
      channels: [Float64Array.from({ length: 2048 }, (_, i) => (i - 1024) / 32768)] }));
    for (const [selector, width] of [["-c:0", 1], ["-c:1", 2]] as const) {
      const result = await shell.exec(`ffmpeg -v error -y -i /in.wav ${selector} pcm_u8 /out.wav`);
      assert.equal(result.exitCode, 0, result.stderr);
      const wav = Buffer.from(await readFuseFile(fs, "/out.wav"));
      assert.equal(wav.toString("ascii", 0, 4), "RIFF");
      let payloadBytes: number | undefined;
      for (let offset = 12; offset + 8 <= wav.length;) {
        const size = wav.readUInt32LE(offset + 4);
        if (wav.toString("ascii", offset, offset + 4) === "data") payloadBytes = size;
        offset += 8 + size + (size % 2);
      }
      assert.equal(payloadBytes, 2048 * width);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

test("bundled ffmpeg resolves absolute codec indexes after mapping audio and video", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    await writeFuseFile(fs, "/video", new Uint8Array(16));
    await writeFuseFile(fs, "/audio", new Uint8Array(32));
    for (const audioFirst of [false, true]) {
      const audio = audioFirst ? 0 : 1;
      const video = audioFirst ? 1 : 0;
      const result = await shell.exec("ffmpeg -v error -f rawvideo -pixel_format gray -video_size 4x4 -i /video " +
        "-f s16le -ar 8000 -ac 1 -i /audio " +
        (audioFirst ? "-map 1:a -map 0:v " : "-map 0:v -map 1:a ") +
        `-c:a pcm_s16le -c:${audio} pcm_u8 -c:${video} rawvideo -f framecrc pipe:1`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.ok(result.stdout.includes(`#media_type ${audio}: audio\n#codec_id ${audio}: pcm_u8\n`), result.stdout);
      assert.ok(result.stdout.includes(`#media_type ${video}: video\n#codec_id ${video}: rawvideo\n`), result.stdout);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

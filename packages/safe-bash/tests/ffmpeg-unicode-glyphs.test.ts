import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2/libass (Liberation Sans, Serif, Mono) and FFmpeg Wasm
// drawtext (DejaVu Sans, Sans Mono) all distinguish these five glyphs. Compare
// those relationships without fixing the bundled font or its antialiasing.
for (const filter of ["drawtext", "subtitles"]) {
  test(`bundled ffmpeg ${filter} preserves accented Latin and Cyrillic glyphs`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = new Uint8Array(128 * 96 * 3);
    const frames = new Map<string, Uint8Array>();
    let reserved = 0;
    let peak = 0;
    const command = createFfmpegCommand();
    try {
      await writeFuseFile(fs, "/in", input);
      for (const text of ["?", "é", "ñ", "Ж", "Я", "?"]) {
        let stderr = "";
        const captions = new TextEncoder().encode(`1\n00:00:00,000 --> 00:00:01,000\n${text}\n`);
        await writeFuseFile(fs, "/captions.srt", captions);
        const result = await command.execute({
          command: "ffmpeg", fs, cwd: "/", env: {}, stdin: toByteSource(""),
          signal: AbortSignal.timeout(10000), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          memoryBudget: { reserve(bytes) {
            reserved += bytes;
            peak = Math.max(peak, reserved);
            return () => { reserved -= bytes; };
          } },
          args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "rgb24",
            "-video_size", "128x96", "-framerate", "1", "-i", "/in", "-vf",
            filter === "drawtext" ? `drawtext=text=${text}:fontsize=12:fontcolor=white:x=8:y=8`
              : "subtitles=/captions.srt",
            "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "/out"]
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(reserved, 0, "completed rendering releases its memory reservations");
        const frame = await readFuseFile(fs, "/out");
        assert.equal(frame.length, input.length);
        assert.ok(frame.some(value => value > 0), `${text} must render a visible glyph`);
        for (const [previous, pixels] of frames) {
          if (text === previous) assert.deepEqual(frame, pixels, "literal ? stays unchanged between jobs");
          else assert.notDeepEqual(frame, pixels, `${text} must not render as ${previous}`);
        }
        frames.set(text, frame.slice());
        assert.deepEqual(await readFuseFile(fs, "/in"), input);
        assert.deepEqual(await readFuseFile(fs, "/captions.srt"), captions);
      }
      assert.ok(peak > 0, "the caller accounts for the renderer's memory");
    } finally { await fs.destroy(); }
  });
}

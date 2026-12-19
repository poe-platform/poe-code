import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { before, it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

for (const [width, height] of [[64, 48], [384, 288]] as const) {
  it(`subtitles preserve supplied-font lowercase glyphs at ${width}x${height}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const frameBytes = width * height * 3;
    const captions = ["Hello", "HELLO", "H????"].map((text, index) =>
      `${index + 1}\n00:00:0${index},000 --> 00:00:0${index + 1},000\n${text}\n`).join("\n");
    let stderr = "";
    try {
      await writeFuseFile(fs, "/in", new Uint8Array(4 * frameBytes));
      await writeFuseFile(fs, "/captions.srt", new TextEncoder().encode(captions));
      await writeFuseFile(fs, "/DejaVuSans.ttf", readFileSync(new URL(
        "../../safe-bash-command-imagemagick/src/fixtures/DejaVuSans.ttf", import.meta.url)));
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "info", "-y", "-f", "rawvideo", "-pixel_format", "rgb24",
          "-video_size", `${width}x${height}`, "-framerate", "1", "-i", "/in",
          "-vf", "subtitles=/captions.srt:fontsdir=/:force_style=Fontname=DejaVu Sans",
          "-frames:v", "4", "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.ok(stderr.includes("Loading font file '/DejaVuSans.ttf'"), stderr);
      assert.ok(stderr.includes("fontselect: (DejaVu Sans, 400, 0) -> DejaVuSans"), stderr);
      const output = await readFuseFile(fs, "/out");
      assert.equal(output.length, 4 * frameBytes);
      const mixed = output.subarray(0, frameBytes);
      const upper = output.subarray(frameBytes, 2 * frameBytes);
      const missing = output.subarray(2 * frameBytes, 3 * frameBytes);
      for (const frame of [mixed, upper, missing]) {
        assert.ok(frame.some(value => value > 0), "each active cue renders visible glyphs");
      }
      // Compare semantic controls without fixing renderer-specific antialiasing.
      assert.notDeepEqual(mixed, upper, "Hello must not render as HELLO");
      assert.notDeepEqual(mixed, missing, "lowercase must not fall back to question marks");
      assert.ok(output.subarray(3 * frameBytes).every(value => value === 0), "expired cues leave the frame black");
    } finally { await fs.destroy(); }
  });
}

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { before, it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// Recorded three-frame input, cue timing and ICU 74 hyphen break opportunities.
// The archived native build lacks Unicode wrapping; assert geometry, not glyph bytes.
for (const [width, height] of [[120, 72], [160, 96]] as const) {
  it(`wraps hyphenated subtitles with Unicode line breaking at ${width}x${height}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const frameBytes = width * height * 4;
    const input = new Uint8Array(frameBytes * 3);
    for (let i = 3; i < input.length; i += 4) input[i] = 64;
    try {
      await writeFuseFile(fs, "/in", input);
      await writeFuseFile(fs, "/DejaVuSans.ttf", readFileSync(new URL(
        "../../safe-bash/tests/fixtures/subtitle-fonts/DejaVuSans.ttf", import.meta.url)));
      const bands: number[] = [];
      for (const [text, wrap] of [["Blue-green-", "1"], ["Blue-green-\nBlue-green-", "1"],
        ["Blue-green-".repeat(13), "0"], ["Blue-green-".repeat(13), "1"]]) {
        await writeFuseFile(fs, "/captions.srt", new TextEncoder().encode(`1\n00:00:01,000 --> 00:00:02,000\n${text}\n\n`));
        let stderr = "";
        let reserved = 0;
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          args: ["-y", "-v", "warning", "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", `${width}x${height}`,
            "-framerate", "1", "-i", "/in", "-vf", `subtitles=filename=/captions.srt:fontsdir=/:force_style='Fontname=DejaVu Sans':wrap_unicode=${wrap}`,
            "-fps_mode", "passthrough", "-pix_fmt", "rgba", "-bitexact", "-f", "rawvideo", "/out"],
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(reserved, 0, "rendering releases every memory reservation");
        const output = await readFuseFile(fs, "/out");
        assert.equal(output.length, input.length);
        assert.deepEqual(output.subarray(0, frameBytes), input.subarray(0, frameBytes));
        assert.deepEqual(output.subarray(frameBytes * 2), input.subarray(frameBytes * 2));
        let peak = 0;
        for (let i = frameBytes; i < frameBytes * 2; i += 4) peak = Math.max(peak, output[i]!);
        const rows = new Set<number>();
        let minX: number = width;
        let maxX = -1;
        for (let i = 0; i < output.length; i += 4) {
          assert.equal(output[i + 3], 64, "alpha remains unchanged");
          if (!output[i] && !output[i + 1] && !output[i + 2]) continue;
          const pixel = (i - frameBytes) / 4;
          // Ignore faint antialiased descenders when separating tiny text lines.
          if (output[i]! > peak / 2) rows.add(Math.floor(pixel / width));
          minX = Math.min(minX, pixel % width); maxX = Math.max(maxX, pixel % width);
        }
        bands.push([...rows].filter(y => !rows.has(y - 1)).length);
        if (wrap === "1") assert.ok(minX > 0 && maxX < width - 1, "caption stays inside both edges");
      }
      assert.deepEqual(bands.slice(0, 3), [1, 2, 1]);
      assert.ok(bands[3]! > 1, "overflow must create separated visible lines");
    } finally { await fs.destroy(); }
  });
}

for (const stop of ["cancel", "budget", "memory"]) {
  it(`keeps Unicode subtitle rendering within the caller ${stop} limit`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", new Uint8Array(120 * 72 * 4));
    await writeFuseFile(fs, "/captions.srt", new TextEncoder().encode(
      `1\n00:00:00,000 --> 01:00:00,000\n${"Blue-green-".repeat(13)}\n\n`));
    const controller = new AbortController();
    const reason = new Error(`subtitle ${stop} limit`);
    let reserved = 0;
    let writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {},
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      args: ["-v", "error", "-stream_loop", "-1", "-f", "rawvideo", "-pixel_format", "rgba",
        "-video_size", "120x72", "-framerate", "1", "-i", "/in", "-vf",
        "subtitles=filename=/captions.srt:wrap_unicode=1", "-pix_fmt", "rgba", "-f", "rawvideo", "pipe:1"],
      stdin: (async function* () {})(),
      stdout: { async write(bytes) {
        assert.ok(bytes.length > 0 && reserved > 0);
        writes++;
        if (stop === "cancel") controller.abort(reason);
      } },
      stderr: { async write() {} },
      checkBudget() { if (stop === "budget" && writes > 0) throw reason; },
      memoryBudget: { reserve(bytes) {
        if (stop === "memory") throw reason;
        reserved += bytes;
        return () => { reserved -= bytes; };
      } }
    })), error => error === reason);
    assert.equal(writes, stop === "memory" ? 0 : 1);
    assert.equal(reserved, 0);
  });
}

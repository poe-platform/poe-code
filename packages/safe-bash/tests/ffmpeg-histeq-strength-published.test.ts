import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-histeq-strength.json" with { type: "json" };

// Native FFmpeg 7.0.2 recordings: two RGBA frames, strength varied with default intensity.
for (const fixture of fixtures) {
  test(`bundled histeq varies strength independently of intensity at ${fixture.size}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(fixture.inputDeflate, "base64"));
    await writeFuseFile(fs, "/in", input);
    const outputs: Buffer[] = [];
    for (const recording of [{ filter: "null", outputDeflate: fixture.inputDeflate }, ...fixture.outputs]) {
      let stderr = "", reserved = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "rgba",
          "-video_size", fixture.size, "-framerate", "4", "-i", "/in", "-vf", recording.filter,
          "-fps_mode", "passthrough", "-pix_fmt", "rgba", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.deepEqual(output, inflateSync(Buffer.from(recording.outputDeflate, "base64")), recording.filter);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(checks > 1);
      assert.equal(reserved, 0);
      outputs.push(output);
    }
    const changed = outputs[1]!.reduce((count, byte, index) => count + Number(byte !== outputs[2]![index]), 0);
    assert.equal(changed, fixture.size === "32x32" ? 6012 : 9395);
  });
}

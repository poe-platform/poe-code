import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-deflate-yuva444p.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 reference bytes: four independent 32x24 planes.
const input = Buffer.from(fixture.input, "base64");

async function run(filter: string) {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    await writeFuseFile(fs, "/in", input);
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuva444p", "-video_size", "32x24",
        "-framerate", "4", "-i", "/in", "-vf", filter, "-vsync", "0", "-pix_fmt", "yuva444p",
        "-f", "rawvideo", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, `${filter}: ${stderr}`);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    return Buffer.from(await readFuseFile(fs, "/out"));
  } finally {
    await fs.destroy();
  }
}

test("bundled deflate matches every YUVA444P reference byte and applies thresholds independently", async () => {
  assert.deepEqual(await run("null"), input);
  const baseline = Buffer.from(fixture.outputs.deflate, "base64");
  for (const [filter, expected] of Object.entries(fixture.outputs)) {
    const output = await run(filter);
    assert.equal(output.length, 4 * 768);
    assert.deepEqual(output, Buffer.from(expected, "base64"), filter);
    if (filter === "deflate") continue;
    const selected = Number(filter.charAt("deflate=threshold".length));
    for (let plane = 0; plane < 4; plane++) {
      const start = plane * 768;
      const changed = output.subarray(start, start + 768)
        .filter((value, index) => value !== baseline[start + index]).length;
      assert.equal(changed, plane === selected ? [344, 340, 355, 340][plane] : 0, `${filter}, plane ${plane}`);
    }
  }
});

test("bundled deflate preserves disabled YUVA444P planes and frames including alpha", async () => {
  for (const filter of ["deflate=0:0:0:0", "deflate=enable=0"]) {
    assert.deepEqual(await run(filter), input, filter);
  }
});

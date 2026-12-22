import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-hsvhold.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 bytes: independent hue and similarity controls, three frames each.
for (const fixture of fixtures) {
  test(`bundled hsvhold matches native selection: ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(fixture.input, "base64"));
    const expected = inflateSync(Buffer.from(fixture.output, "base64"));
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.deepEqual(output, expected);
    const size = input.length / (3 * 4);
    for (let frame = 0; frame < 3; frame++) {
      const start = frame * size * 4;
      assert.deepEqual(output.subarray(start, start + size), input.subarray(start, start + size));
      assert.deepEqual(output.subarray(start + 3 * size, start + 4 * size), input.subarray(start + 3 * size, start + 4 * size));
      for (let pixel = start + size; pixel < start + 3 * size; pixel++) {
        assert.ok(output[pixel] === input[pixel] || output[pixel] === 128, "binary chroma selection");
      }
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}

for (const fixture of fixtures.filter(fixture => fixture.name.endsWith("/base/hue"))) {
  test(`bundled hsvhold input survives a same-format null control: ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(fixture.input, "base64"));
    await writeFuseFile(fs, "/in", input);
    const args = [...fixture.args];
    args[args.indexOf("-vf") + 1] = "null";
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
  });
}

test("bundled ffmpeg holds YUVA444P chroma by value across frames", async () => {
  const input = Buffer.from(Array.from({ length: 768 }, (_, offset) => {
    const pixel = offset % 48;
    return (13 * (pixel % 8) + 29 * Math.floor(pixel / 8) +
      37 * Math.floor(offset / 192) + 53 * (Math.floor(offset / 48) % 4)) % 256;
  }));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuva444p", "-video_size", "8x6",
        "-framerate", "4", "-i", "/in", "-vf", "hsvhold=hue=-180:sat=-0.5:val=0.25:similarity=0.25:blend=0",
        "-fps_mode", "passthrough", "-pix_fmt", "yuva444p", "-bitexact", "-f", "rawvideo", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = await readFuseFile(fs, "/out");
    assert.equal(output.length, input.length);
    // Recorded FFmpeg 7.0.2 output includes unmodified Y/alpha and ordered frames.
    assert.equal(createHash("sha256").update(output).digest("hex"), "85f6dc203f375a098339d3bc2b834a306909796a894952ea1ce3bdabae62cf9a");
  } finally { await fs.destroy(); }
});

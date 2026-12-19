import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled alphamerge copies planar matte bytes without rounding alpha", async () => {
  const fs = createMemoryFuseFileSystem();
  const planeSize = 32 * 32;
  const input = Buffer.concat([40, 80, 120, 160].flatMap(alpha =>
    [100, 90, 140, alpha].map(value => Buffer.alloc(planeSize, value))));
  const matte = Buffer.concat([60, 90, 120, 150].map(value => Buffer.alloc(planeSize, value)));
  // FFmpeg's planar alphamerge copies the gray plane directly into alpha.
  // A packed RGBA roundtrip incorrectly rounds the last matte from 150 to 151.
  const expected = Buffer.concat([60, 90, 120, 150].flatMap(alpha =>
    [100, 90, 140, alpha].map(value => Buffer.alloc(planeSize, value))));
  try {
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/mask", matte);
    let stderr = "";
    const command = createFfmpegCommand();
    const context = {
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    };
    const args = ["-v", "error", "-f", "rawvideo", "-pix_fmt", "yuva444p",
      "-s", "32x32", "-r", "4", "-i", "/in"];
    const result = await command.execute({ ...context, args: [...args,
      "-f", "rawvideo", "-pix_fmt", "gray", "-s", "32x32", "-r", "4", "-i", "/mask",
      "-filter_complex", "[0:v][1:v]alphamerge[v]", "-map", "[v]",
      "-pix_fmt", "yuva444p", "-f", "rawvideo", "/out"] });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/mask")), matte);

    const control = await command.execute({ ...context, args: [...args, "-vf", "null",
      "-pix_fmt", "yuva444p", "-f", "rawvideo", "/control"] });
    assert.equal(control.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/control")), input);
  } finally {
    await fs.destroy();
  }
});

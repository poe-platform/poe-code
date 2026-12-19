import assert from "node:assert/strict";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, createFfprobeCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

const input = Buffer.concat(Array.from({ length: 8 }, (_, i) =>
  Buffer.concat([Buffer.alloc(1024, 16 + 12 * i), Buffer.alloc(512, 128)])));

for (const codec of ["libx264", "h264"]) {
  test(`${codec} constrains baseline and scopes profiles to each output`, async () => {
    const fs = createMemoryFuseFileSystem();
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const context = { command: "ffmpeg", fs, cwd: "/", env: {},
      stdin: (async function* () {})(), signal: AbortSignal.timeout(10000),
      stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } } };
    try {
      await writeFuseFile(fs, "/in", input);
      await writeFuseFile(fs, "/baseline.mp4", new TextEncoder().encode("REPLACE"));
      const result = await createFfmpegCommand().execute({ ...context,
        args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuv420p",
          "-video_size", "32x32", "-framerate", "4", "-i", "/in",
          "-c:v", codec, "-bf", "3", "-profile:v", "baseline", "/baseline.mp4",
          "-c:v", codec, "/default.mp4",
          "-c:v", codec, "-profile:v", "high", "/high.mp4"] });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      for (const [path, profile] of [["/baseline.mp4", 66], ["/high.mp4", 100], ["/default.mp4", 100]] as const) {
        const bytes = Buffer.from(await readFuseFile(fs, path));
        const avcC = bytes.indexOf("avcC");
        assert.ok(avcC > 0);
        assert.equal(bytes[avcC + 5], profile);
        if (profile === 66) assert.ok(bytes[avcC + 6]! & 0x40);
        stdout.length = 0;
        const probe = await createFfprobeCommand().execute({ ...context, command: "ffprobe",
          args: ["-show_frames", "-show_entries", "frame=pict_type", "-of", "json", path] });
        assert.equal(probe.exitCode, 0, Buffer.concat(stderr).toString());
        const frames = JSON.parse(Buffer.concat(stdout).toString()).frames as { pict_type: string }[];
        assert.equal(frames.length, 8);
        if (profile === 66) assert.ok(frames.every(frame => frame.pict_type !== "B"));
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally { await fs.destroy(); }
  });
}

test("invalid H.264 profiles preserve existing output", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    for (const args of [["-profile:v", "unknown"], ["-profile:v", "baseline", "-qp", "0"], ["-profile:v", "baseline", "-pix_fmt", "yuv444p"]]) {
      await writeFuseFile(fs, "/out.mp4", new TextEncoder().encode("KEEP"));
      let stderr = "";
      const result = await createFfmpegCommand().execute({ command: "ffmpeg", fs, cwd: "/", env: {},
        signal: AbortSignal.timeout(10000), stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuv420p",
          "-video_size", "32x32", "-framerate", "4", "-i", "/in", "-c:v", "libx264", ...args, "/out.mp4"] });
      assert.notEqual(result.exitCode, 0);
      assert.match(stderr, /profile/);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out.mp4")), "KEEP");
    }
  } finally { await fs.destroy(); }
});

test("profile encoding retains input limits and frame selection", async () => {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [];
  let stderr = "";
  const context = { command: "ffmpeg", fs, cwd: "/", env: {},
    stdin: (async function* () {})(), signal: AbortSignal.timeout(10000),
    stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuv420p",
      "-video_size", "32x32", "-framerate", "4", "-i", "/in", "-c:v", "libx264",
      "-profile:v", "baseline", "-frames:v", "2", "/out.mp4"] };
  try {
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/out.mp4", new TextEncoder().encode("KEEP"));
    const limited = await createFfmpegCommand({ limits: { maxInputBytes: 1 } }).execute(context);
    assert.notEqual(limited.exitCode, 0);
    assert.match(stderr, /input limit/);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out.mp4")), "KEEP");
    stderr = "";
    const result = await createFfmpegCommand().execute(context);
    assert.equal(result.exitCode, 0, stderr);
    const probe = await createFfprobeCommand().execute({ ...context, command: "ffprobe",
      args: ["-count_frames", "-show_entries", "stream=nb_read_frames", "-of", "json", "/out.mp4"] });
    assert.equal(probe.exitCode, 0, stderr);
    assert.equal(JSON.parse(Buffer.concat(stdout).toString()).streams[0].nb_read_frames, "2");
  } finally { await fs.destroy(); }
});

test("deferred output opening retains overwrite checks for encoding and stream copy", async () => {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  const context = { command: "ffmpeg", fs, cwd: "/", env: {},
    stdin: (async function* () {})(), signal: AbortSignal.timeout(10000), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } };
  try {
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/out.mp4", new TextEncoder().encode("KEEP"));
    const encode = ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv420p",
      "-video_size", "32x32", "-framerate", "4", "-i", "/in", "-c:v", "libx264", "-profile:v", "baseline"];
    const source = await createFfmpegCommand().execute({ ...context, args: [...encode, "/source.mp4"] });
    assert.equal(source.exitCode, 0, stderr);
    const copy = ["-v", "error", "-i", "/source.mp4", "-c", "copy"];
    for (const args of [encode, copy]) {
      stderr = "";
      const result = await createFfmpegCommand().execute({ ...context, args: [...args, "-n", "/out.mp4"] });
      // FFmpeg 8 maps the AVERROR_EXIT overwrite refusal to a successful exit.
      assert.equal(result.exitCode, 0, stderr);
      assert.match(stderr, /already exists/);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out.mp4")), "KEEP");
    }
    const copied = await createFfmpegCommand().execute({ ...context, args: [...copy, "-y", "/out.mp4"] });
    assert.equal(copied.exitCode, 0, stderr);
    assert.ok((await readFuseFile(fs, "/out.mp4")).length > 4);
  } finally { await fs.destroy(); }
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import cases from "./fixtures/ffmpeg-codecview.json" with { type: "json" };

// FFmpeg 7.0.2 recordings, including the textured gray/YUV420 range round trip.
for (const fixture of cases) {
  test(`bundled codecview matches native bytes and frame count for ${fixture.name}`, async () => {
    const input = inflateSync(Buffer.from(fixture.input, "base64"));
    const expected = inflateSync(Buffer.from(fixture.output, "base64"));
    const fs = createMemoryFuseFileSystem();
    let reserved = 0;
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, input.length);
      assert.deepEqual(output, expected);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}

test("bundled codecview reserves memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const fixture = cases[0]!;
  await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.input, "base64")));
  const reason = new Error("codecview memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled codecview stops active processing on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = cases[0]!;
    await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.input, "base64")));
    const controller = new AbortController();
    const reason = new Error(`stop codecview: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-stream_loop", "-1", ...fixture.args.slice(0, -1), "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) {
        assert.ok(bytes.length > 0);
        assert.ok(reserved > 0);
        writes++;
        if (stop === "cancel") controller.abort(reason);
      } },
      stderr: { async write() {} },
      checkBudget() { if (stop === "budget" && writes > 0) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    })), error => error === reason);
    assert.equal(writes, 1);
    assert.equal(reserved, 0);
  });
}

// Recorded FFmpeg 7.0.2: four identical 16x16 YUV420P frames. mestimate
// emits three I frames; codecview changes only the four 8x8 block centers.
for (const [filter, frames, centers] of [
  ["codecview=mv_type=fp:frame_type=if", 4, [68, 156, 124, 56]],
  ["mestimate=mb_size=8:search_param=4,codecview=mv_type=fp:frame_type=if", 3, [12, 100, 68, 0]],
  ["mestimate=mb_size=8:search_param=4,codecview=mvt=bp:ft=if", 3, [12, 100, 68, 0]],
  ["mestimate=mb_size=8:search_param=4,codecview=mvt=fp+bp:ft=if", 3, [212, 44, 12, 200]],
  ["mestimate=mb_size=8:search_param=4,codecview=mvt=fp:ft=pf", 3, [68, 156, 124, 56]],
  ["mestimate=mb_size=8:search_param=4,codecview=mvt=bp:ft=bf", 3, [68, 156, 124, 56]]
] as const) {
  test(`bundled ffmpeg selects motion vectors with ${filter}`, async () => {
    const frame = Buffer.alloc(384);
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) frame[y * 16 + x] = 12 + (7 * x + 3 * y + x * y) % 220;
    }
    for (let i = 256; i < frame.length; i++) frame[i] = i % 2 ? 174 : 74;
    const input = Buffer.concat([frame, frame, frame, frame]);
    const expected = Buffer.from(frame);
    for (const [i, offset] of [68, 76, 196, 204].entries()) expected[offset] = centers[i]!;
    const fs = createMemoryFuseFileSystem();
    let reserved = 0;
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "yuv420p",
          "-video_size", "16x16", "-framerate", "4", "-i", "/in", "-vf", filter,
          "-fps_mode", "passthrough", "-pix_fmt", "yuv420p", "-bitexact", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.concat(Array(frames).fill(expected)));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}

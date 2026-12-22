import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-signature-xml.json" with { type: "json" };

function inputFrames(width: number, frames: number): Uint8Array {
  const bytes = new Uint8Array(width * 128 * 3 / 2 * frames);
  let offset = 0;
  for (let frame = 0; frame < frames; frame++) {
    for (let plane = 0; plane < 3; plane++) {
      for (let y = 0; y < (plane === 0 ? 128 : 64); y++) {
        for (let x = 0; x < (plane === 0 ? width : width / 2); x++) {
          bytes[offset++] = 16 + (13 * x + 7 * y + 29 * frame + 43 * plane) % 220;
        }
      }
    }
  }
  return bytes;
}

function args(width = 128): string[] {
  return ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv420p", "-video_size", `${width}x128`,
    "-framerate", "4", "-i", "/in", "-vf", "signature=filename=/result:format=xml",
    "-pix_fmt", "yuv420p", "-f", "rawvideo", "/out"];
}

// Complete MPEG-7 XML recorded with FFmpeg 7.0.2, including every descriptor digit.
for (const fixture of fixtures) {
  test(`bundled ffmpeg exports signature XML for ${fixture.width}x128, ${fixture.frames} frames`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inputFrames(fixture.width, fixture.frames);
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, checks = 0, peakMemory = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: args(fixture.width), fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peakMemory = Math.max(peakMemory, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/out"), input);
    assert.deepEqual(await readFuseFile(fs, "/in"), input);
    assert.equal(Buffer.from(await readFuseFile(fs, "/result")).toString(),
      inflateSync(Buffer.from(fixture.xml, "base64")).toString());
    assert.ok(checks > 1);
    assert.ok(peakMemory > 0);
    assert.equal(reserved, 0);
  });
}

test("signature XML side output obeys the file byte limit", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", inputFrames(128, 3));
  let stderr = "", reserved = 0;
  const result = await createFfmpegCommand({ limits: { maxFileBytes: 512 } }).execute({
    // Discard the video so the XML side output is the only file being written.
    command: "ffmpeg", args: [...args().slice(0, -2), "null", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  });
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("file write limit exceeded"), stderr);
  assert.ok((await readFuseFile(fs, "/result")).length <= 512);
  assert.equal(reserved, 0);
});

test("signature XML admits memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", inputFrames(128, 3));
  const reason = new Error("signature memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, values) { allocations++; return Reflect.construct(target, values); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: args(), fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes > 0); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
});

for (const stop of ["cancel", "budget"]) {
  test(`signature XML stops active processing on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", inputFrames(128, 3));
    const controller = new AbortController();
    const reason = new Error(`stop signature: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-stream_loop", "-1", ...args().slice(0, -1), "pipe:1"],
      fs, cwd: "/", env: {},
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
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

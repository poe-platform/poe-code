import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: three YUVA444P frames at 16x12 and 24x16.
const cases = JSON.parse(gunzipSync(readFileSync(new URL(
  "./fixtures/ffmpeg-hsvkey-hue.json.gz", import.meta.url
))).toString()) as { name: string; args: string[]; inputHex: string; expectedHex: string }[];

for (const fixture of [...cases, ...cases.filter(fixture => fixture.name.endsWith("/base/hue")).map(fixture => {
  const args = [...fixture.args];
  args[args.indexOf("-vf") + 1] = "null";
  return { ...fixture, name: `${fixture.name}/null`, args, expectedHex: fixture.inputHex };
})]) {
  test(`bundled ffmpeg matches ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(fixture.inputHex, "hex");
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.deepEqual(output, Buffer.from(fixture.expectedHex, "hex"));
    const pixels = input.length / (3 * 4);
    for (let frame = 0; frame < 3; frame++) {
      const start = frame * pixels * 4;
      assert.deepEqual(output.subarray(start, start + 3 * pixels), input.subarray(start, start + 3 * pixels));
      if (!fixture.name.endsWith("/null")) {
        assert.ok(output.subarray(start + 3 * pixels, start + 4 * pixels).every(alpha => alpha === 0 || alpha === 255));
      }
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(peak >= 512 * 1024 * 1024, "admits the bounded runtime heap, including frame storage");
    assert.ok(checks > 1, "checks the execution budget while processing");
    assert.equal(reserved, 0, "releases runtime memory");
  });
}

test("bundled hsvkey rejects memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const fixture = cases[1]!;
  await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
  const reason = new Error("hsvkey memory refused");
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
  test(`bundled hsvkey stops active processing on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = cases[1]!;
    await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
    const controller = new AbortController();
    const reason = new Error(`stop hsvkey: ${stop}`);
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

test("bundled hsvkey replaces YUVA8 alpha using value distance and preserves YUV", async t => {
  const width = 8, height = 6, frames = 4;
  const size = width * height;
  const input = Buffer.alloc(size * 4 * frames);
  const expected = Buffer.alloc(input.length);
  for (let frame = 0; frame < frames; frame++) {
    const start = frame * size * 4;
    for (let pixel = 0; pixel < size; pixel++) {
      const x = pixel % width, y = Math.floor(pixel / width);
      input[start + pixel] = (13 * x + 29 * y + 37 * frame) % 256;
      input[start + size + pixel] = input[start + 2 * size + pixel] = [128, 0, 255, 128][frame]!;
      input[start + 3 * size + pixel] = (31 * x + 11 * y + 47 * frame) % 256;
    }
    expected.set(input.subarray(start, start + 3 * size), start);
    for (let pixel = 0; pixel < size; pixel++) {
      // FFmpeg 7.0.2 agrees with this integer form of (5/4)*(Y/255 - 0.5)^2 < 1/16.
      expected[start + 3 * size + pixel] = 5 * (2 * input[start + pixel]! - 255) ** 2 < 255 ** 2 ? 0 : 255;
    }
  }
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", input);
  for (const filter of ["null", "hsvkey=hue=-180:sat=-0.5:val=0.5:similarity=0.25:blend=0"]) {
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "info", "-y", "-f", "rawvideo", "-pixel_format", "yuva444p",
        "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in", "-vf", filter,
        "-fps_mode", "passthrough", "-pix_fmt", "yuva444p", "-bitexact", "-f", "rawvideo", "/out"],
      stdin: { async *[Symbol.asyncIterator]() {} }, stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), filter === "null" ? input : expected, filter);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  }
});

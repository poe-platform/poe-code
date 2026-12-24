import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const input = Buffer.from("0a141e28".repeat(6), "hex");
const args = ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gray",
  "-video_size", "2x2", "-framerate", "6", "-i", "/in", "-vf", "tmix=frames=1024",
  "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"];

for (const weights of ["", ":weights=2|1"]) {
  test(`bundled tmix refuses a 256-byte budget before publishing${weights}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/out", Buffer.from("keep"));
    const reason = new Error("tmix memory budget exceeded");
    let allocations = 0, admissions = 0;
    t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
      construct(target, values) { allocations++; return Reflect.construct(target, values); }
    }));
    await assert.rejects(async () => createFfmpegCommand().execute({
      command: "ffmpeg", args: args.map(value => value === "tmix=frames=1024" ? value + weights : value),
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() { assert.fail("output after rejection"); } },
      stderr: { async write() {} },
      memoryBudget: { reserve(bytes) {
        admissions++;
        assert.ok(bytes > 256);
        throw reason;
      } }
    }), error => error === reason);
    assert.equal(admissions, 1);
    assert.equal(allocations, 0);
    assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), "keep");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  });
}

// Constant frames stay unchanged for either 1024-slot weighting. The changing
// sample references below were recorded with native FFmpeg 7.0.2.
for (const [format, rate, filter, source, expected] of [
  ["gray", "6", "tmix=frames=1024", input, input],
  ["gray", "6", "tmix=frames=1024:weights=2|1", input, input],
  ["gray16be", "1", "tmix=frames=2",
    Buffer.from("ffff80010001c351fffd0001ffff03fffffb01017fff0309", "hex"),
    Buffer.from("ffff80010001c351fffe4001800063a8fffc0081bfff0384", "hex")],
  ["gray", "5", "sendcmd=c='0.4 tmix weights 1|3',tmix=frames=2",
    Buffer.from([12, 120, 230, 70, 100, 40].flatMap(value => [value, value, value, value])),
    Buffer.from([12, 66, 202, 110, 92, 55].flatMap(value => [value, value, value, value]))]
] as const) {
  test(`bundled tmix releases admitted memory for ${format} ${filter}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", source);
    const memoryBytes = 64 * 1024 * 1024;
    let reserved = 0, peak = 0, stderr = "";
    const result = await createFfmpegCommand({ limits: { memoryBytes } }).execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
        "-video_size", "2x2", "-framerate", rate, "-i", "/in", "-vf", filter,
        "-fps_mode", "passthrough", "-pix_fmt", format, "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), source);
    assert.ok(peak >= memoryBytes);
    assert.equal(reserved, 0);
  });
}

test("bundled tmix releases memory when cancelled during mixing", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", input);
  const controller = new AbortController(), reason = new Error("stop tmix");
  let reserved = 0, writes = 0;
  await assert.rejects(async () => createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-stream_loop", "-1", ...args.slice(0, -1), "pipe:1"],
    fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
    stdin: (async function* () {})(), stderr: { async write() {} },
    stdout: { async write(bytes) {
      assert.ok(bytes.length > 0);
      assert.ok(reserved > 0);
      writes++;
      controller.abort(reason);
    } },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  }), error => error === reason);
  assert.ok(writes > 0);
  assert.equal(reserved, 0);
});

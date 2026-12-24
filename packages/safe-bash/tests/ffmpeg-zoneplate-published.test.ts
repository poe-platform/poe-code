import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 YUV444P recordings with nonzero spatial/temporal coefficients.
// Each offset is applied to its chroma plane immediately before the lookup.
const chromaCases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-zoneplate-chroma.json.gz", import.meta.url))).toString()) as {
  size: string; option: string; args: string[]; expected: string;
}[];

for (const { size, option, args, expected } of chromaCases) {
  test(`bundled zoneplate preserves independent chroma phases: ${option} at ${size}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.deepEqual(output, Buffer.from(expected, "hex"));
    if (option === "baseline") return;
    const baseline = Buffer.from(chromaCases.find(entry => entry.size === size && entry.option === "baseline")!.expected, "hex");
    const [width, height] = size.split("x").map(Number);
    const planeSize = width! * height!;
    const changedPlane = option === "ku" ? 1 : 2;
    for (let offset = 0; offset < output.length; offset += planeSize * 3) {
      for (let plane = 0; plane < 3; plane++) {
        const start = offset + plane * planeSize;
        const actual = output.subarray(start, start + planeSize);
        const control = baseline.subarray(start, start + planeSize);
        if (plane === changedPlane) assert.notDeepEqual(actual, control);
        else assert.deepEqual(actual, control, `${option} must preserve plane ${plane}`);
      }
    }
  });
}

// Recorded FFmpeg 7.0.2 outputs: every RGB24 byte is 0x80 with default phase coefficients.
const cases = ([[32, 24, 2], [64, 48, 2], [64, 48, 4]] as const).map(([width, height, frames]) => ({
  width, height, frames,
  args: ["-v", "error", "-f", "lavfi", "-i", `zoneplate=size=${width}x${height}:rate=4`,
    "-frames:v", String(frames), "-pix_fmt", "rgb24", "-bitexact", "-f", "rawvideo", "/out"]
}));

for (const { args, width, height, frames } of cases) {
  test(`bundled zoneplate matches every native sample at ${width}x${height}, ${frames} frames`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, width * height * frames * 3);
    assert.equal(output.findIndex(byte => byte !== 0x80), -1, "first differing native byte");
    assert.ok(checks > 1, "generation must keep consulting the caller budget");
    assert.ok(peak >= output.length);
    assert.equal(reserved, 0);
  });
}

test("bundled zoneplate admits memory before allocating the worker", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error("zoneplate memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(async () => createFfmpegCommand().execute({
    command: "ffmpeg", args: cases[0]!.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() { assert.fail("diagnostic after memory rejection"); } },
    memoryBudget: { reserve(bytes) { assert.ok(bytes > 0); throw reason; } }
  }), error => error === reason);
  assert.equal(allocations, 0);
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled zoneplate stops ongoing generation on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const controller = new AbortController(), reason = new Error(`zoneplate ${stop}`);
    let reserved = 0, bytes = 0;
    await assert.rejects(async () => createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i", "zoneplate=size=128x96:rate=25",
        "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(), stderr: { async write() {} },
      stdout: { async write(chunk) {
        assert.ok(reserved > 0);
        bytes += chunk.length;
        if (stop === "cancel") controller.abort(reason);
      } },
      checkBudget() { if (stop === "budget" && bytes > 0) throw reason; },
      memoryBudget: { reserve(size) { reserved += size; return () => { reserved -= size; }; } }
    }), error => error === reason);
    assert.ok(bytes > 0, "generation must start before interruption");
    assert.equal(reserved, 0);
  });
}

test("bundled zoneplate charges generated RGB bytes across frames", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const frameSize = 32 * 24 * 3;
  let written = 0, stderr = "";
  const result = await createFfmpegCommand({ limits: { maxOutputBytes: frameSize * 2 - 1 } }).execute({
    command: "ffmpeg", args: [...cases[0]!.args.slice(0, -1), "pipe:1"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { written += bytes.length; } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("limit exceeded"), stderr);
  assert.equal(written, frameSize, "admit the first frame and reject the next before writing it");
});

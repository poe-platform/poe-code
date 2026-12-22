import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import samples from "./fixtures/ffmpeg-cropdetect-motion.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 stationary gray frames, with and without mestimate side data.
for (const sample of samples) for (const fixture of sample.cases) {
  test(`bundled cropdetect motion ${fixture.name}/${sample.width} matches all rectangle fields and bytes`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const frame = inflateSync(Buffer.from(sample.frame, "base64"));
    assert.equal(frame.length, sample.width ** 2);
    const input = Buffer.concat(Array(4).fill(frame));
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.concat(Array(fixture.frames).fill(frame)));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    const fields = ["x1", "x2", "y1", "y2", "w", "h", "x", "y"];
    const rectangle = fields.map((field, i) => `${field}:${fixture.rectangle[i]}`).join(" ");
    const reports = stderr.split("\n").filter(line => line.includes("x1:"))
      .map(line => line.slice(line.indexOf("x1:")));
    const [,,,, width, height, x, y] = fixture.rectangle;
    assert.deepEqual(reports, Array.from({ length: fixture.frames }, (_, n) =>
      `${rectangle} pts:${n} t:${(n / 4).toFixed(6)} limit:0.094118 crop=${width}:${height}:${x}:${y}`));
    const metadata = stderr.split("\n").filter(line => line.includes("lavfi.cropdetect."))
      .map(line => line.slice(line.indexOf("lavfi.cropdetect.")));
    assert.deepEqual(metadata, Array.from({ length: fixture.frames }, () => [
      ...fields.map((field, i) => `lavfi.cropdetect.${field}=${fixture.rectangle[i]}`),
      "lavfi.cropdetect.limit=0.094118"
    ]).flat());
    assert.ok(checks > 0);
    assert.equal(reserved, 0);
  });
}

test("bundled motion crop detection admits memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error("crop motion memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: samples[0]!.cases[1]!.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled motion crop detection stops active processing on ${stop}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const sample = samples[0]!;
    await writeFuseFile(fs, "/in", Buffer.concat(Array(4).fill(inflateSync(Buffer.from(sample.frame, "base64")))));
    const controller = new AbortController();
    const reason = new Error(`stop crop motion: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-stream_loop", "-1", ...sample.cases[1]!.args.slice(0, -1), "pipe:1"],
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

test("bundled motion crop detection bounds cumulative diagnostics", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const sample = samples[0]!;
  await writeFuseFile(fs, "/in", Buffer.concat(Array(4).fill(inflateSync(Buffer.from(sample.frame, "base64")))));
  let stderr = "", reserved = 0;
  const result = await createFfmpegCommand({ limits: { maxOutputBytes: 16384 } }).execute({
    command: "ffmpeg", args: ["-stream_loop", "-1", ...sample.cases[1]!.args.slice(0, -3), "-f", "null", "-"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  });
  assert.equal(result.exitCode, 1);
  assert.ok(stderr.includes("lavfi.cropdetect.x1=3"), stderr);
  const error = "ffmpeg: Media output limit exceeded\n";
  assert.ok(stderr.endsWith(error), stderr);
  assert.ok(Buffer.byteLength(stderr) <= 16384 + Buffer.byteLength(error));
  assert.equal(reserved, 0);
});

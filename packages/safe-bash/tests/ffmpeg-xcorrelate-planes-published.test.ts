import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: six YUV444P primary frames at 4 fps, with
// three 4x4 reference frames at 3 fps. Masks select Y (1) or Cb/Cr (6).
const fixtures = JSON.parse(gunzipSync(readFileSync(new URL(
  "./fixtures/ffmpeg-xcorrelate-planes.json.gz", import.meta.url
))).toString()) as {
  name: string; args: string[]; inputHex: string; secondHex: string; expectedHex: string;
}[];

for (const fixture of fixtures) {
  test(`bundled ${fixture.name} matches recorded correlation and preserves disabled planes`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(fixture.inputHex, "hex");
    const reference = Buffer.from(fixture.secondHex, "hex");
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/in2", reference);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() { assert.fail("unexpected stdout"); } },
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
    const expected = Buffer.from(fixture.expectedHex, "hex");
    assert.equal(output.length, input.length, "preserves all six primary frames");
    assert.equal(output.length, expected.length);
    assert.equal(output.findIndex((byte, index) => byte !== expected[index]), -1, "first differing reference byte");
    const size = Number(fixture.args[fixture.args.indexOf("-video_size") + 1]!.split("x")[0]);
    const planeBytes = size * size;
    const mask = Number(fixture.args[fixture.args.indexOf("-filter_complex") + 1]!.split("planes=")[1]);
    for (let frame = 0; frame < 6; frame++) {
      for (let plane = 0; plane < 3; plane++) {
        const start = (frame * 3 + plane) * planeBytes;
        const actual = output.subarray(start, start + planeBytes);
        const original = input.subarray(start, start + planeBytes);
        if (mask & (1 << plane)) assert.notDeepEqual(actual, original, "selected plane is correlated");
        else assert.deepEqual(actual, original, "disabled plane passes through exactly");
      }
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), reference);
    assert.ok(peak >= 512 * 1024 * 1024, "admits the bounded heap including frame buffers");
    assert.equal(reserved, 0);
    assert.ok(checks > 1);
  });
}

for (const limit of ["input", "operations"]) {
  test(`bundled xcorrelate enforces ${limit} limits without replacing output`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = fixtures[0]!;
    const input = Buffer.from(fixture.inputHex, "hex");
    const reference = Buffer.from(fixture.secondHex, "hex");
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/in2", reference);
    await writeFuseFile(fs, "/out", new TextEncoder().encode("KEEP"));
    let stderr = "", reserved = 0;
    const limits = limit === "input"
      ? { maxInputBytes: input.length + reference.length - 1 }
      : { maxOperations: 1 };
    const result = await createFfmpegCommand({ limits }).execute({
      command: "ffmpeg", args: ["-y", ...fixture.args], fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() { assert.fail("output after limit rejection"); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 1, stderr);
    assert.ok(stderr.includes(`Media ${limit === "input" ? "input" : "operation"} limit exceeded`), stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "KEEP");
    assert.equal(reserved, 0);
  });
}

test("bundled xcorrelate admits memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const fixture = fixtures[0]!;
  await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
  await writeFuseFile(fs, "/in2", Buffer.from(fixture.secondHex, "hex"));
  const reason = new Error("xcorrelate memory refused");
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
  test(`bundled xcorrelate stops between output frames on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = fixtures[0]!;
    await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
    await writeFuseFile(fs, "/in2", Buffer.from(fixture.secondHex, "hex"));
    const controller = new AbortController();
    const reason = new Error(`stop xcorrelate: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: [...fixture.args.slice(0, -1), "-flush_packets", "1", "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) {
        assert.equal(bytes.length, 8 * 8 * 3, "one YUV444P frame");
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

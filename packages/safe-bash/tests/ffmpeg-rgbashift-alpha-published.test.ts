import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-rgbashift-alpha.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: three GBRAP frames at 4 fps, with independent alpha.
for (const fixture of reference) {
  for (const sample of fixture.cases) {
    test(`bundled ${sample.filter} preserves GBR and shifts alpha at ${fixture.width}x${fixture.height}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = inflateSync(Buffer.from(fixture.input, "base64"));
      const expected = inflateSync(Buffer.from(sample.output, "base64"));
      await writeFuseFile(fs, "/in", input);
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: [
          "-v", "error", "-f", "rawvideo", "-pixel_format", "gbrap",
          "-video_size", `${fixture.width}x${fixture.height}`, "-framerate", "4", "-i", "/in",
          "-vf", sample.filter, "-fps_mode", "passthrough", "-pix_fmt", "gbrap", "-f", "rawvideo", "/out"
        ],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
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
      assert.equal(stderr, "");
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, fixture.width * fixture.height * 4 * 3);
      assert.equal(output.length, expected.length);
      assert.equal(output.findIndex((value, index) => value !== expected[index]), -1, "first differing recorded byte");
      const plane = fixture.width * fixture.height;
      for (let frame = 0; frame < 3; frame++) {
        const offset = frame * plane * 4;
        assert.deepEqual(output.subarray(offset, offset + 3 * plane), input.subarray(offset, offset + 3 * plane));
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(peak >= 512 * 1024 * 1024, "admits the bounded runtime heap before processing");
      assert.ok(checks > 1, "checks the execution budget during processing");
      assert.equal(reserved, 0, "releases runtime memory");
    });
  }
}

const args = [
  "-v", "error", "-f", "rawvideo", "-pixel_format", "gbrap", "-video_size", "16x12",
  "-framerate", "4", "-i", "/in", "-vf", "rgbashift=ah=2:av=2", "-pix_fmt", "gbrap", "-f", "rawvideo", "/out"
];

test("bundled rgbashift admits memory before allocating its runtime", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", inflateSync(Buffer.from(reference[0]!.input, "base64")));
  const reason = new Error("alpha plane memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, values) { allocations++; return Reflect.construct(target, values); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled rgbashift stops alpha processing on ${stop}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", inflateSync(Buffer.from(reference[0]!.input, "base64")));
    const controller = new AbortController();
    const reason = new Error(`stop alpha shift: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-stream_loop", "-1", ...args.slice(0, -1), "pipe:1"],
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

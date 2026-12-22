import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-fillborders-reflect.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: two 16x12 frames at 2 fps, borders 2/3/1/2.
// Each recording was repeated with identical bytes and checked by a scalar model.
for (const fixture of reference) {
  test(`bundled fillborders reflect preserves native ${fixture.format} borders and interior`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(fixture.input, "base64"));
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.deepEqual(output, inflateSync(Buffer.from(fixture.output, "base64")));
    const planes = fixture.format === "gray" ? 1 : 4;
    assert.equal(output.length, 2 * planes * 16 * 12);
    for (let frame = 0; frame < 2; frame++) {
      for (let plane = 0; plane < planes; plane++) {
        const offset = (frame * planes + plane) * 16 * 12;
        // Reflection skips the interior edge pixel on both axes, including alpha.
        for (const [x, y, sourceX, sourceY] of [[0, 0, 4, 2], [15, 0, 9, 2], [0, 11, 4, 7], [15, 11, 9, 7]] as const) {
          assert.equal(output[offset + y * 16 + x], input[offset + sourceY * 16 + sourceX], `frame ${frame}, plane ${plane} corner`);
        }
        for (let y = 1; y < 10; y++) {
          assert.deepEqual(output.subarray(offset + y * 16 + 2, offset + y * 16 + 13),
            input.subarray(offset + y * 16 + 2, offset + y * 16 + 13), `frame ${frame}, plane ${plane} interior`);
        }
      }
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}

test("bundled reflect rejects memory admission before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const fixture = reference[1]!;
  await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.input, "base64")));
  const reason = new Error("reflect memory refused");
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
  test(`bundled reflect stops active plane processing on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = reference[1]!;
    await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.input, "base64")));
    const controller = new AbortController(), reason = new Error(`stop reflect: ${stop}`);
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

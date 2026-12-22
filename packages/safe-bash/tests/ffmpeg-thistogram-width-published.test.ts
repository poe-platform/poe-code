import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-thistogram-width.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: five 12x8 YUVA444P frames at 4 fps.
for (const fixture of reference.cases) {
  for (const option of ["width", "w"]) {
    test(`bundled thistogram retains YUVA history with ${option}=${fixture.width}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = inflateSync(Buffer.from(reference.input, "base64"));
      const expected = inflateSync(Buffer.from(fixture.output, "base64"));
      await writeFuseFile(fs, "/in", input);
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: reference.args.map(arg => arg.replace("width=4", `${option}=${fixture.width}`)),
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
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      const planeSize = fixture.width * 256, frameSize = planeSize * 4;
      assert.equal(output.length, frameSize * 5);
      assert.equal(output.length, expected.length);
      assert.equal(output.findIndex((value, index) => value !== expected[index]), -1, "first differing recorded byte");
      for (let plane = 0; plane < 4; plane++) {
        for (let row = 0; row < 256; row++) {
          const offset = plane * planeSize + row * fixture.width;
          // The initial snapshot contains only column zero, even after wrapping.
          const background = plane === 0 ? 0 : 127;
          for (let column = 1; column < fixture.width; column++) {
            assert.equal(output[offset + column], background);
          }
          // Input five retains columns 1-3 from input four.
          assert.deepEqual(output.subarray(frameSize * 4 + offset + 1, frameSize * 4 + offset + 4),
            output.subarray(frameSize * 3 + offset + 1, frameSize * 3 + offset + 4));
          if (fixture.width === 6) assert.equal(output[frameSize * 4 + offset + 5], background);
        }
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(peak >= 512 * 1024 * 1024, "reserves the WASM heap containing live history and output copies");
      assert.ok(checks > 1, "checks the execution budget while processing");
      assert.equal(reserved, 0, "releases the runtime reservation");
    });
  }
}

test("bundled thistogram admits its history and output memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", inflateSync(Buffer.from(reference.input, "base64")));
  const reason = new Error("thistogram memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: reference.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled thistogram stops active history processing on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", inflateSync(Buffer.from(reference.input, "base64")));
    const controller = new AbortController(), reason = new Error(`stop thistogram: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-stream_loop", "-1", ...reference.args.slice(0, -1), "pipe:1"],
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

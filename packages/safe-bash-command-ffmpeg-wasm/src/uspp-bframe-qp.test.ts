import assert from "node:assert/strict";
import { before, test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";
import fixture from "./fixtures/uspp-bframe-qp.json" with { type: "json" };

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// FFmpeg 7.0.2 recordings: ten 64x64 YUV420P frames, I B B P B B P B B P.
// B QP is 10; the cached non-B QP is 2–4. The six B frames and following
// P frames 3 and 6 differ between settings, including temporal encoder state.
for (const item of fixture.cases) {
  test(`${item.name} matches every recorded byte through decoder drain`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(fixture.input, "base64"));
    const expected = inflateSync(Buffer.from(item.expected, "base64"));
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    let reserved = 0;
    let peak = 0;
    let checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: item.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        assert.ok(bytes > 0);
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 10 * 64 * 64 * 3 / 2);
    assert.equal(output.length, expected.length);
    assert.equal(output.findIndex((value, index) => value !== expected[index]), -1, "first differing native byte");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1);
    assert.ok(peak > input.length && peak <= 514 * 1024 * 1024, "bounds runtime and transfer buffers");
    assert.equal(reserved, 0);
  });

  for (const stop of ["cancel", "budget"]) {
    test(`${item.name} stops active processing on ${stop} and releases memory`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.input, "base64")));
      const controller = new AbortController();
      const reason = new Error(`stop ${item.name}: ${stop}`);
      let reserved = 0;
      let writes = 0;
      await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-stream_loop", "-1", ...item.args.slice(0, -1), "pipe:1"],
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
}

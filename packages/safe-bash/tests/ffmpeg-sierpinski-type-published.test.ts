import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: triangle/carpet with seed 42 and jump 1,
// four grayscale frames at 32x16/2 fps and 48x24/3 fps.
const cases = JSON.parse(gunzipSync(readFileSync(new URL(
  "./fixtures/ffmpeg-sierpinski-type.json.gz", import.meta.url
))).toString()) as { name: string; args: string[]; expectedReport: string }[];

for (const fixture of cases) {
  test(`bundled sierpinski matches ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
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
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), fixture.expectedReport);
    assert.ok(peak >= 512 * 1024 * 1024, "reserves the worker heap, including generated frames");
    assert.ok(checks > 1, "checks the execution budget while generating frames");
    assert.equal(reserved, 0, "releases runtime memory");
  });
}

test("bundled sierpinski rejects memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error("sierpinski memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: cases[0]!.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
  await assert.rejects(readFuseFile(fs, "/out"));
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled sierpinski stops active generation on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const controller = new AbortController(), reason = new Error(`stop sierpinski: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-v", "error", "-f", "lavfi", "-i", "sierpinski=size=32x16:rate=2:seed=42:jump=1:type=triangle",
        "-pix_fmt", "gray", "-f", "rawvideo", "-flush_packets", "1", "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(), stderr: { async write() {} },
      stdout: { async write(bytes) {
        assert.equal(bytes.length, 32 * 16);
        assert.ok(reserved > 0);
        writes++;
        if (stop === "cancel") controller.abort(reason);
      } },
      checkBudget() { if (stop === "budget" && writes > 0) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    })), error => error === reason);
    assert.equal(writes, 1);
    assert.equal(reserved, 0);
  });
}

import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-aspectralstats-centroid.json" with { type: "json" };

// FFmpeg 7.0.2 recording: 192 mono PCM16 samples at 8 kHz, 64-sample windows.
test("bundled aspectralstats publishes only the selected centroid in Hz on all six frames", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = Buffer.from(fixture.inputHex, "hex");
  await writeFuseFile(fs, "/in", input);
  let stderr = "", reserved = 0, peak = 0, checks = 0;
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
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
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/tags")), fixture.tags);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  assert.ok(checks > 1);
  assert.ok(peak >= 512 * 1024 * 1024);
  assert.equal(reserved, 0);
});

for (const stop of ["memory", "budget", "cancel"]) {
  test(`bundled aspectralstats honors ${stop} limits and releases reservations`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
    const controller = new AbortController(), reason = new Error(`stop aspectralstats: ${stop}`);
    let reserved = 0, writes = 0, allocations = 0;
    if (stop === "memory") {
      t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
        construct(target, args) { allocations++; return Reflect.construct(target, args); }
      }));
    }
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-stream_loop", "-1", "-f", "s16le",
        "-ar", "8000", "-ac", "1", "-i", "/in", "-af", "aspectralstats=win_size=64:measure=centroid",
        "-f", "s16le", "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) {
        assert.ok(bytes.length > 0);
        assert.ok(reserved > 0);
        writes++;
        if (stop === "cancel") controller.abort(reason);
      } },
      stderr: { async write() {} },
      checkBudget() { if (stop === "budget" && writes) throw reason; },
      memoryBudget: { reserve(bytes) {
        if (stop === "memory") {
          assert.ok(bytes >= 512 * 1024 * 1024);
          throw reason;
        }
        reserved += bytes;
        return () => { reserved -= bytes; };
      } }
    })), error => error === reason);
    assert.equal(writes, stop === "memory" ? 0 : 1);
    assert.equal(allocations, 0);
    assert.equal(reserved, 0);
  });
}

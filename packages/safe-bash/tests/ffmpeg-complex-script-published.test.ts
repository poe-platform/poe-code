import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-complex-script.json" with { type: "json" };

// First 64 samples of recorded FFmpeg 7.0.2 PCM for volume=1 and volume=0.5.
for (const recording of fixture.cases) {
  test(`bundled ffmpeg reads ${recording.args[12]} as a complex filtergraph script`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
    for (const [path, hex] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, path, Buffer.from(hex, "hex"));
    }
    let stderr = "", checks = 0, reserved = 0, peak = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: recording.args, fs, cwd: "/", env: {},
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
    assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"), recording.expectedHex);
    assert.equal(Buffer.from(await readFuseFile(fs, "/in")).toString("hex"), fixture.inputHex);
    for (const [path, hex] of Object.entries(fixture.files)) {
      assert.equal(Buffer.from(await readFuseFile(fs, path)).toString("hex"), hex);
    }
    assert.ok(checks > 0);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  });
}

test("bundled ffmpeg preserves output when the graph script is missing", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
  await writeFuseFile(fs, "/out", Buffer.from("keep"));
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: fixture.cases[0]!.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("/graph0"), stderr);
  assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), "keep");
});

test("bundled ffmpeg refuses script execution when memory admission fails", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error("script memory refused");
  await assert.rejects(async () => createFfmpegCommand().execute({
    command: "ffmpeg", args: fixture.cases[0]!.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes > 0); throw reason; } }
  }), error => error === reason);
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled ffmpeg stops an active script on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
    await writeFuseFile(fs, "/graph1", Buffer.from(fixture.files["/graph1"], "hex"));
    const controller = new AbortController(), reason = new Error(`stop script: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(async () => createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-stream_loop", "-1", ...fixture.cases[1]!.args.slice(0, -1), "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(), stderr: { async write() {} },
      stdout: { async write(bytes) {
        assert.ok(bytes.length > 0);
        assert.ok(reserved > 0);
        writes++;
        if (stop === "cancel") controller.abort(reason);
      } },
      checkBudget() { if (stop === "budget" && writes > 0) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    }), error => error === reason);
    assert.equal(writes, 1);
    assert.equal(reserved, 0);
  });
}

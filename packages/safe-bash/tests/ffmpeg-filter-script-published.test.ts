import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// First 16 mono samples and matching FFmpeg 7.0.2 outputs from the
// recorded volume=1 / volume=0.5 filter_script cases. No native tools run here.
const input = Buffer.from("000010050b0ada0e6913a417791bd71eb021f823a425ad260f27c926db254a24", "hex");
const half = Buffer.from("0000880206056d07b409d20bbc0d6c0fd810fc11d212561388136413ee122512", "hex");

for (const [script, filter, expected] of [
  ["graph", "volume=1", input],
  ["/work/graph", "volume=0.5", half]
] as const) {
  test(`bundled ffmpeg reads ${filter} from virtual script ${script}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await mkdirFusePath(fs, "/work");
    await writeFuseFile(fs, "/work/in", input);
    await writeFuseFile(fs, "/work/graph", Buffer.from(filter));
    let stderr = "", checks = 0, reserved = 0, peak = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "1",
        "-i", "in", "-filter_script", script, "-t", "1.7", "-f", "s16le", "out"],
      fs, cwd: "/work", env: {}, signal: AbortSignal.timeout(10000),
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
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/work/out")), expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/work/in")), input);
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/graph")).toString(), filter);
    assert.ok(checks > 0);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  });
}

test("bundled ffmpeg rejects a missing filter script without overwriting output", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", input);
  await writeFuseFile(fs, "/out", Buffer.from("KEEP"));
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "1",
      "-i", "/in", "-filter_script", "/missing", "-f", "s16le", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("/missing"), stderr);
  assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), "KEEP");
});

for (const stop of ["cpu", "memory", "cancel"]) {
  test(`bundled filter scripts preserve ${stop} admission and output`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/graph", Buffer.from("volume=0.5"));
    await writeFuseFile(fs, "/out", Buffer.from("KEEP"));
    const reason = new Error(`stop filter script: ${stop}`);
    const controller = new AbortController();
    if (stop === "cancel") controller.abort(reason);
    let reserved = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "1",
        "-i", "/in", "-filter_script", "/graph", "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
      checkBudget() { if (stop === "cpu") throw reason; },
      memoryBudget: { reserve(bytes) {
        if (stop === "memory") throw reason;
        reserved += bytes;
        return () => { reserved -= bytes; };
      } }
    })), error => error === reason);
    assert.equal(reserved, 0);
    assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), "KEEP");
  });
}

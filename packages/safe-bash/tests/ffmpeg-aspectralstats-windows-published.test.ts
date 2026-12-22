import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import cases from "./fixtures/ffmpeg-aspectralstats.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 output: window weights and float32 accumulation are
// observable in mean/variance metadata even though the PCM must remain exact.
for (const reference of cases) {
  test(`bundled ${reference.name} preserves PCM and complete metadata`, async () => {
    const fs = createMemoryFuseFileSystem();
    let reserved = 0;
    try {
      await writeFuseFile(fs, "/in", Buffer.from(reference.inputHex, "hex"));
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: reference.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"), reference.hex);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/tags")), reference.tags);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}

for (const stop of ["cancel", "budget"]) {
  test(`bundled aspectralstats stops active processing on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(cases[0]!.inputHex, "hex"));
    const controller = new AbortController();
    const reason = new Error(`stop spectral analysis: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-stream_loop", "-1", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in",
        "-af", "aspectralstats=win_size=32:overlap=0:win_func=hann:measure=mean+variance", "-f", "s16le", "pipe:1"],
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
    assert.ok(writes > 0);
    assert.equal(reserved, 0);
  });
}

for (const target of ["/tags", "-"]) test(`bundled aspectralstats charges metadata written to ${target} and releases memory`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reference = cases[0]!;
  await writeFuseFile(fs, "/in", Buffer.from(reference.inputHex, "hex"));
  await writeFuseFile(fs, "/out", new TextEncoder().encode("KEEP"));
  let reserved = 0, stderr = "";
  // PCM fits within this limit; the complete metadata report does not.
  const args = reference.args.map(arg => arg.replace("file=/tags", `file=${target}`));
  const limits = target === "-" ? { maxOutputBytes: 160 } : { maxFileBytes: 160 };
  const result = await createFfmpegCommand({ limits }).execute({
    command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  });
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes(target === "-" ? "output limit exceeded" : "file write limit exceeded"), stderr);
  assert.equal(reserved, 0);
});

test("bundled aspectralstats reserves runtime memory before writing output", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", Buffer.from(cases[0]!.inputHex, "hex"));
  await writeFuseFile(fs, "/out", new TextEncoder().encode("KEEP"));
  const reason = new Error("spectral memory exhausted");
  let reserved = 0;
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: cases[0]!.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { reserved += bytes; throw reason; } }
  })), error => error === reason);
  assert.ok(reserved > 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "KEEP");
});

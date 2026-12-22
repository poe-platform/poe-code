import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-arnndn.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: exact PCM16, including the initial 480-frame delay.
// The zero-weight model exercises loading, channel history and mixing, not denoising quality.
for (const row of fixture.cases) {
  test(`bundled ${row.filter}: ${row.channels} channels, ${row.frames} frames`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(fixture.inputs[row.channels === 1 ? "1" : "2"], "base64"))
      .subarray(0, row.frames * row.channels * 2);
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/voice.rnnn", new TextEncoder().encode(fixture.model));
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "s16le", "-ar", "48000", "-ac", String(row.channels),
        "-i", "/in", "-af", row.filter, "-bitexact", "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes; peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = await readFuseFile(fs, "/out");
    assert.equal(output.length, input.length);
    assert.equal(createHash("sha256").update(output).digest("hex"), row.sha256);
    assert.ok(peak >= 512 * 1024 * 1024, "admit the runtime containing model and channel history");
    assert.equal(reserved, 0);
    assert.ok(checks > 1);
  });
}

for (const model of ["-", "pipe:3", "missing.rnnn", "invalid.rnnn"]) {
  test(`bundled arnndn reads model ${model} as a workspace file`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await mkdirFusePath(fs, "/work");
    if (model !== "missing.rnnn") {
      await writeFuseFile(fs, `/work/${model}`, new TextEncoder().encode(model === "invalid.rnnn" ? "invalid model" : fixture.model));
    }
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i", "sine=sample_rate=48000:duration=0.01",
        "-af", `arnndn=m='${model === "pipe:3" ? "pipe\\:3" : model}'`, "-f", "s16le", "/out"],
      fs, cwd: "/work", env: {}, signal: AbortSignal.timeout(10000),
      stdin: { async *[Symbol.asyncIterator]() {
        yield new Uint8Array();
        assert.fail("model must not read stdin");
      } },
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    if (model === "-" || model === "pipe:3") {
      assert.equal(result.exitCode, 0, stderr);
      assert.equal((await readFuseFile(fs, "/out")).length, 960);
    } else {
      assert.notEqual(result.exitCode, 0);
      assert.ok(stderr.includes("Error"), stderr);
    }
  });
}

for (const stop of ["memory", "input", "cancel", "budget"]) {
  test(`bundled arnndn enforces ${stop} limits and releases its reservation`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(fixture.inputs["2"], "base64"));
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/voice.rnnn", new TextEncoder().encode(fixture.model));
    const controller = new AbortController(), reason = new Error(`stop arnndn: ${stop}`);
    let reserved = 0, writes = 0, stderr = "";
    const execution = Promise.resolve(createFfmpegCommand({
      // PCM alone fits: the model must also count toward input admission.
      limits: stop === "input" ? { maxInputBytes: input.length } : {}
    }).execute({
      command: "ffmpeg", args: ["-v", "error", "-stream_loop", "-1", "-f", "s16le", "-ar", "48000", "-ac", "2",
        "-i", "/in", "-af", "arnndn=voice.rnnn", "-f", "s16le", "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) {
        assert.ok(bytes.length > 0);
        assert.ok(reserved > 0);
        writes++;
        if (stop === "cancel") controller.abort(reason);
      } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { if (stop === "budget" && writes > 0) throw reason; },
      memoryBudget: { reserve(bytes) {
        assert.ok(bytes >= 512 * 1024 * 1024);
        if (stop === "memory") throw reason;
        reserved += bytes;
        return () => { reserved -= bytes; };
      } }
    }));
    if (stop === "input") {
      assert.notEqual((await execution).exitCode, 0);
      assert.ok(stderr.includes("input limit exceeded"), stderr);
    } else await assert.rejects(execution, error => error === reason);
    assert.equal(writes, stop === "cancel" || stop === "budget" ? 1 : 0);
    assert.equal(reserved, 0);
  });
}

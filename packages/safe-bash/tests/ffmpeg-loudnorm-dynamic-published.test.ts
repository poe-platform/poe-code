import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-loudnorm-dynamic.json" with { type: "json" };

// Exact PCM16 inputs and complete output hashes recorded with FFmpeg 7.0.2.
// The middle-level PCM8 LRA=20 case uses native -cpuflags 0: AVX changes one
// sample by one unit; scalar/SSE2 and WebAssembly agree on every output byte.
for (const fixture of reference.cases) {
  test(`bundled ${fixture.filter} preserves ${fixture.format} precision for ${fixture.input}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = gunzipSync(Buffer.from(reference.inputs[fixture.input as keyof typeof reference.inputs], "base64"));
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    let reserved = 0;
    let peak = 0;
    let checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in",
        "-af", fixture.filter, "-ar", "8000", "-c:a", `pcm_${fixture.format}`, "-f", fixture.format, "/out"],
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
    const output = await readFuseFile(fs, "/out");
    assert.equal(output.length, fixture.bytes);
    assert.equal(createHash("sha256").update(output).digest("hex"), fixture.sha256);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(peak > input.length, "accounts for runtime and output memory");
    assert.ok(checks > 1, "checks the execution budget while running");
    assert.equal(reserved, 0, "releases runtime memory");
  });
}

for (const stop of ["cancel", "budget", "memory"]) {
  test(`bundled dynamic loudnorm honors the caller ${stop} limit`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", gunzipSync(Buffer.from(reference.inputs.step, "base64")));
    const controller = new AbortController();
    const reason = new Error(`loudnorm ${stop} limit`);
    let reserved = 0;
    let writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-stream_loop", "-1", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in",
        "-af", "loudnorm=LRA=1", "-ar", "8000", "-f", "s16le", "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) {
        assert.ok(bytes.length > 0 && reserved > 0);
        writes++;
        if (stop === "cancel") controller.abort(reason);
      } },
      stderr: { async write() {} },
      checkBudget() { if (stop === "budget" && writes > 0) throw reason; },
      memoryBudget: { reserve(bytes) {
        if (stop === "memory") throw reason;
        reserved += bytes;
        return () => { reserved -= bytes; };
      } }
    })), error => error === reason);
    assert.equal(writes, stop === "memory" ? 0 : 1);
    assert.equal(reserved, 0);
  });
}

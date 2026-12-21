import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

async function run(length: number, filter = "asetnsamples=n=32:p=0,alatency", graph = false, level = "info") {
  const input = Buffer.alloc(length * 4);
  for (let i = 0; i < length; i++) {
    input.writeInt16LE((i % 7 - 3) * 256, i * 4);
    input.writeInt16LE((i % 11 - 5) * 128, i * 4 + 2);
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-hide_banner", "-nostats", "-v", level, "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
        ...(graph ? ["-filter_complex", `[0:a]${filter}[out]`, "-map", "[out]"] : ["-af", filter]),
        "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    return { stderr, input, output: Buffer.from(await readFuseFile(fs, "/out")) };
  } finally {
    await fs.destroy();
  }
}

// Recorded FFmpeg 7.0.2 results also match the bundled FFmpeg 8 runtime:
// unchanged PCM, minimum one sample, and 512-sample raw PCM packets.
for (const [length, maximum] of [[65, 65], [257, 257], [1025, 512]] as const) {
  test(`bundled alatency preserves ${length} samples and reports reframer buffering`, async () => {
    const { stderr, input, output } = await run(length);
    assert.deepEqual(output, input);
    const measurements = stderr.split("\n").filter(line => line.includes(" latency: "))
      .map(line => line.slice(line.indexOf("] ") + 2));
    assert.deepEqual(measurements, ["Min latency: 1", `Max latency: ${maximum}`]);
  });
}

test("bundled alatency preserves frame metadata and PTS in a named complex graph", async () => {
  const { stderr, input, output } = await run(65,
    "asetnsamples=32:0,asetpts=PTS+32,ametadata=add:key=origin:value=test,alatency@meter,ametadata=print", true);
  assert.deepEqual(output, input);
  assert.equal(stderr.split("origin=test").length - 1, 3, stderr);
  assert.ok(stderr.includes("frame:0    pts:32      pts_time:0.004"), stderr);
  assert.ok(stderr.includes("frame:2    pts:96      pts_time:0.012"), stderr);
  assert.ok(stderr.includes("Min latency: 1"), stderr);
  assert.ok(stderr.includes("Max latency: 32"), stderr);
});

test("bundled alatency respects quiet logging", async () => {
  const { stderr, input, output } = await run(65, "asetnsamples=32:0,alatency", false, "quiet");
  assert.deepEqual(output, input);
  assert.equal(stderr, "");
});

test("bundled alatency enforces input and file-write budgets", async () => {
  for (const limits of [{ maxInputBytes: 32 }, { maxFileBytes: 32 }]) {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", new Uint8Array(65 * 4));
      await writeFuseFile(fs, "/out", new TextEncoder().encode("KEEP"));
      let stderr = "";
      const result = await createFfmpegCommand({ limits }).execute({
        command: "ffmpeg", args: ["-y", "-v", "error", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
          "-af", "asetnsamples=32:0,alatency", "-f", "s16le", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.notEqual(result.exitCode, 0);
      assert.ok(stderr.includes("limit exceeded"), stderr);
      const output = await readFuseFile(fs, "/out");
      if ("maxInputBytes" in limits) assert.equal(new TextDecoder().decode(output), "KEEP");
      else assert.ok(output.length <= limits.maxFileBytes);
    } finally {
      await fs.destroy();
    }
  }
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, type FfmpegLimits } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recording: four 8x6 H.264 frames at 25 fps, stream-copied
// with -output_ts_offset 1 to add a one-second empty MP4 edit.
const input = readFileSync(new URL("./fixtures/ffmpeg-delayed-h264.mp4", import.meta.url));
const sizes = [837, 307, 289, 277];
const checksums = ["0x8eea4d00", "0x4bb49cac", "0x3a858e71", "0x25d4858a"];

async function run(args: string[], limits?: Partial<FfmpegLimits>) {
  const fs = createMemoryFuseFileSystem();
  let stderr = "", reserved = 0, budgetChecks = 0;
  try {
    await writeFuseFile(fs, "/in.mp4", input);
    await writeFuseFile(fs, "/out", Buffer.from("keep"));
    const result = await createFfmpegCommand({ limits: {
      maxInputBytes: input.length, maxFileBytes: 4096, maxOutputBytes: 4096,
      timeoutMs: 10000, ...limits
    } }).execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-y", ...args, "-c:v", "copy", "-f", "framecrc", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { budgetChecks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        return () => { reserved -= bytes; };
      } }
    });
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.mp4")), input);
    assert.ok(budgetChecks > 0);
    assert.equal(reserved, 0);
    const output = new TextDecoder().decode(await readFuseFile(fs, "/out"));
    return { result, stderr, output };
  } finally { await fs.destroy(); }
}

for (const ignore of [undefined, "0", "1"]) {
  test(`bundled FFmpeg ignore_editlist=${ignore ?? "default"} selects the MP4 packet timeline`, async () => {
    const { result, stderr, output } = await run(["-copyts",
      ...(ignore === undefined ? [] : ["-ignore_editlist", ignore]), "-i", "/in.mp4", "-map", "0:v"]);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.ok(output.includes("#tb 0: 1/12800\n"), output);
    const rows = output.trim().split("\n").filter(line => !line.startsWith("#"))
      .map(line => line.split(",").map(field => field.trim()));
    assert.deepEqual(rows, sizes.map((size, index) => {
      const timestamp = String(index * 512 + (ignore === "1" ? 0 : 12800));
      return ["0", timestamp, timestamp, "512", String(size), checksums[index]];
    }));
  });
}

for (const flags of [[], ["-copyts", "-start_at_zero"]]) {
  test(`bundled FFmpeg retains timestamp rebasing with ${flags.join(" ") || "default flags"}`, async () => {
    const { result, stderr, output } = await run([...flags, "-ignore_editlist", "0", "-i", "/in.mp4"]);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output.trim().split("\n").filter(line => !line.startsWith("#"))
      .map(line => line.split(",").slice(1, 3).map(Number)),
    [0, 512, 1024, 1536].map(timestamp => [timestamp, timestamp]));
  });
}

test("bundled FFmpeg resets ignore_editlist for the next input", async () => {
  const { result, stderr, output } = await run(["-copyts", "-ignore_editlist", "1", "-i", "/in.mp4",
    "-i", "/in.mp4", "-map", "0:v", "-map", "1:v"], { maxInputBytes: input.length * 2 });
  assert.equal(result.exitCode, 0, stderr);
  const rows = output.trim().split("\n").filter(line => !line.startsWith("#"))
    .map(line => line.split(",").map(field => field.trim()));
  for (const stream of [0, 1]) {
    assert.ok(output.includes(`#tb ${stream}: 1/12800\n`), output);
    assert.deepEqual(rows.filter(row => row[0] === String(stream)), sizes.map((size, index) => {
      const timestamp = String(index * 512 + stream * 12800);
      return [String(stream), timestamp, timestamp, "512", String(size), checksums[index]];
    }));
  }
});

for (const ignore of ["0", "1"]) {
  test(`bundled FFmpeg ignore_editlist=${ignore} honors input limits`, async () => {
    const { result, stderr, output } = await run(["-copyts", "-ignore_editlist", ignore, "-i", "/in.mp4"],
      { maxInputBytes: input.length - 1 });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes("input limit exceeded"), stderr);
    assert.equal(output, "keep");
  });

  test(`bundled FFmpeg ignore_editlist=${ignore} honors output limits`, async () => {
    const { result, stderr, output } = await run(["-copyts", "-ignore_editlist", ignore, "-i", "/in.mp4"],
      { maxFileBytes: 32 });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes("file write limit exceeded"), stderr);
    assert.ok(Buffer.byteLength(output) <= 32);
  });

  for (const stop of ["cpu", "memory"]) {
    test(`bundled FFmpeg ignore_editlist=${ignore} honors ${stop} refusal`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await writeFuseFile(fs, "/in.mp4", input);
      await writeFuseFile(fs, "/out", Buffer.from("keep"));
      const reason = new Error(`${stop} budget exhausted`);
      await assert.rejects(async () => createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "error", "-y", "-copyts", "-ignore_editlist", ignore, "-i", "/in.mp4",
          "-c:v", "copy", "-f", "framecrc", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
        checkBudget() { if (stop === "cpu") throw reason; },
        memoryBudget: { reserve() {
          if (stop === "memory") throw reason;
          return () => {};
        } }
      }), error => error === reason);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.mp4")), input);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "keep");
    });
  }
}

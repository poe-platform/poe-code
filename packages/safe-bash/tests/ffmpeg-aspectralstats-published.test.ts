import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, type FfmpegLimits } from "../src/commands/ffmpeg/index.js";

const filter = "asetnsamples=n=32:p=0,aspectralstats=win_size=32:overlap=0:measure=mean+variance,ametadata=print";

async function run(input: Buffer, graph = filter, complex = false, limits?: Partial<FfmpegLimits>) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/out", new TextEncoder().encode("KEEP"));
    let stderr = "";
    const result = await createFfmpegCommand(limits ? { limits } : {}).execute({
      command: "ffmpeg", args: ["-hide_banner", "-nostats", "-y", "-v", "info", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
        ...(complex ? ["-filter_complex", `[0:a]${graph}[out]`, "-map", "[out]"] : ["-af", graph]),
        "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    return { ...result, stderr, output: Buffer.from(await readFuseFile(fs, "/out")) };
  } finally {
    await fs.destroy();
  }
}

// Recorded FFmpeg 7.0.2 behavior: zero spectra have exactly zero mean and
// variance in both channels, including the final one-sample frame.
for (const count of [65, 257, 1025]) {
  test(`bundled aspectralstats preserves ${count} stereo samples and every frame's metadata`, async () => {
    const input = Buffer.alloc(count * 4);
    const result = await run(input);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, input);
    const actual = result.stderr.split("\n").filter(line => line.includes("] frame:") || line.includes("] lavfi.aspectralstats."))
      .map(line => line.slice(line.indexOf("] ") + 2));
    const expected: string[] = [];
    for (let start = 0, n = 0; start < count; start += 32, n++) {
      expected.push(`frame:${String(n).padEnd(5)}pts:${String(start).padEnd(7)} pts_time:${start / 8000}`);
      for (const channel of [1, 2]) expected.push(`lavfi.aspectralstats.${channel}.mean=0`, `lavfi.aspectralstats.${channel}.variance=0`);
    }
    assert.deepEqual(actual, expected);
  });
}

test("bundled aspectralstats exposes nonzero channel measurements to metadata selection in a named graph", async () => {
  const input = Buffer.alloc(64 * 4);
  for (let i = 32; i < 64; i++) {
    input.writeInt16LE(16384, i * 4);
    input.writeInt16LE(8192, i * 4 + 2);
  }
  const result = await run(input,
    "asetnsamples=32:0,asetpts=PTS+32,ametadata=add:key=origin:value=test," +
    "aspectralstats@meter=win_size=32:win_func=rect:overlap=0:measure=mean+variance," +
    "ametadata=select:key=lavfi.aspectralstats.1.mean:value=0.01:function=greater,ametadata=print", true);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, input.subarray(32 * 4));
  assert.ok(result.stderr.includes("frame:0    pts:64      pts_time:0.008"), result.stderr);
  assert.ok(result.stderr.includes("origin=test"), result.stderr);
  // Constant input has only the DC bin: mean = amplitude / 16,
  // variance = amplitude² * 15 / 256 (Nyquist is excluded).
  for (const [channel, mean, variance] of [[1, "0.03125", "0.0146484"], [2, "0.015625", "0.00366211"]]) {
    assert.ok(result.stderr.includes(`lavfi.aspectralstats.${channel}.mean=${mean}\n`), result.stderr);
    assert.ok(result.stderr.includes(`lavfi.aspectralstats.${channel}.variance=${variance}\n`), result.stderr);
  }
});

test("bundled aspectralstats enforces input and file-write budgets", async () => {
  for (const limits of [{ maxInputBytes: 32 }, { maxFileBytes: 32 }]) {
    const result = await run(Buffer.alloc(65 * 4), filter, false, limits);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("limit exceeded"), result.stderr);
    if ("maxInputBytes" in limits) assert.equal(result.output.toString(), "KEEP");
    else assert.ok(result.output.length <= limits.maxFileBytes);
  }
});

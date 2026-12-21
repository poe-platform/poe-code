import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

async function run(length: number, filter = "asetnsamples=n=32:p=0,abench=start,acopy,abench=stop",
  graph = false, level = "info") {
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

// FFmpeg 7.0.2 recordings: unchanged stereo PCM and ceil(length / 32) timing
// events, including repeated-log compression. Durations vary between runs.
for (const length of [65, 257, 1025]) {
  test(`bundled abench preserves ${length} stereo samples and reports frame timings`, async () => {
    const { stderr, input, output } = await run(length);
    assert.deepEqual(output, input);
    let events = 0;
    for (const line of stderr.split("\n")) {
      const marker = line.indexOf(" t:");
      if (marker >= 0) {
        const fields = line.slice(marker + 1).trim().split(" ").map(field => field.split(":"));
        assert.deepEqual(fields.map(field => field[0]), ["t", "avg", "max", "min"]);
        const [time, average, max, min] = fields.map(field => Number(field[1])) as [number, number, number, number];
        assert.ok([time, average, max, min].every(value => Number.isFinite(value) && value >= 0), line);
        assert.ok(min <= time && time <= max, line);
        assert.ok(min <= average && average <= max, line);
        events++;
      } else if (line.includes("Last message repeated ")) {
        events += Number(line.split("Last message repeated ")[1]!.split(" ")[0]);
      }
    }
    assert.equal(events, Math.ceil(length / 32), stderr);
  });
}

test("bundled abench consumes its timer and preserves other frame metadata and PTS", async () => {
  const { stderr, input, output } = await run(65,
    "asetnsamples=32:0,asetpts=PTS+32,ametadata=add:key=origin:value=test," +
    "abench@begin=action=start,ametadata=print:key=lavfi.bench.start_time," +
    "abench@end=action=stop,abench=stop,ametadata=print", true, "repeat+info");
  assert.deepEqual(output, input);
  assert.equal(stderr.split(" t:").length - 1, 3, stderr);
  const timers = stderr.split("\n").filter(line => line.includes("lavfi.bench.start_time="));
  assert.equal(timers.length, 3, stderr);
  assert.ok(timers.every(line => Number.isSafeInteger(Number(line.split("lavfi.bench.start_time=")[1]))));
  assert.equal(stderr.split("origin=test").length - 1, 3, stderr);
  assert.ok(stderr.includes("frame:0    pts:32      pts_time:0.004"), stderr);
  assert.ok(stderr.includes("frame:2    pts:96      pts_time:0.012"), stderr);
});

test("bundled abench supports numeric actions and quiet logging", async () => {
  const { stderr, input, output } = await run(65, "abench=0,acopy,abench=1", false, "quiet");
  assert.deepEqual(output, input);
  assert.equal(stderr, "");
});

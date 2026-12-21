import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/setrange.json" with { type: "json" };

async function run(input: Buffer, size: string, filter: string, options?: FfmpegCommandsOptions,
  graph = false, controller = new AbortController(), cancelOnFrame = false) {
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args: ["-v", "info", "-y", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", size,
      "-framerate", "4", "-i", "/in",
      ...(graph ? ["-filter_complex", `[0:v]${filter}[out]`, "-map", "[out]"] : ["-vf", filter]),
      "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: controller.signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) {
      const text = new TextDecoder().decode(bytes);
      stderr += text;
      if (cancelOnFrame && text.startsWith("[showinfo] n:")) controller.abort(new Error("stop setrange"));
    } }
  }, volume);
  return { result, stderr, output: volume.readFileSync("/out") };
}

// FFmpeg 7.0.2 recordings: range metadata changes while every raw sample is retained.
for (const { width, height, filter, range, statistics } of cases) {
  it(`matches recorded ${filter} for ${width}x${height}/${statistics.length}`, async () => {
    const input = Buffer.alloc(width * height * statistics.length);
    for (let n = 0; n < statistics.length; n++) {
      for (let y = 4; y < height - 4; y++) input.fill(200, n * width * height + y * width + 4 + n, n * width * height + y * width + width - 4);
    }
    const { result, stderr, output } = await run(input, `${width}x${height}`, filter);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, input);
    assert.deepEqual(stderr.trim().split("\n").slice(2), statistics.flatMap((stats, n) => [
      `[showinfo] n:${n} pts:${n} pts_time:${n / 4} duration:1 duration_time:0.25 fmt:gray cl:unspecified sar:0/1 s:${width}x${height} i:P iskey:1 type:I checksum:${stats}`,
      `[showinfo] color_range:${range} color_space:unknown color_primaries:unknown color_trc:unknown`
    ]));
  });
}

for (const [option, range] of [["", "pc"], ["auto", "pc"], ["unknown", "unknown"], ["unspecified", "unknown"],
  ["tv", "tv"], ["mpeg", "tv"], ["pc", "pc"], ["jpeg", "pc"], ["range=limited", "tv"], ["-1", "pc"], ["0", "unknown"], ["1", "tv"], ["2", "pc"]]) {
  it(`accepts setrange ${option || "default"}`, async () => {
    const input = Buffer.from([0, 16, 235, 255]);
    const { result, stderr, output } = await run(input, "2x2", `setrange=${option},showinfo=checksum=0`);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, input);
    assert.ok(stderr.includes(`color_range:${range} `), stderr);
  });
}

it("keeps range changes ordered across graph links and preserves selected timestamps", async () => {
  const input = Buffer.from(Array.from({ length: 12 }, (_, i) => i));
  const { result, stderr, output } = await run(input, "2x2",
    "showinfo=0,setrange=limited,framestep=2,setpts=PTS+4,showinfo=0,setrange=auto,showinfo=0,setrange=full,showinfo=0", undefined, true);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, Buffer.concat([input.subarray(0, 4), input.subarray(8)]));
  const colors = stderr.split("\n").filter(line => line.startsWith("[showinfo] color_range:"));
  assert.deepEqual(colors.map(line => line.split(" ")[1]), ["pc", "pc", "pc", "tv", "tv", "tv", "tv", "pc", "pc"].map(range => `color_range:${range}`));
  const rows = stderr.split("\n").filter(line => line.startsWith("[showinfo] n:"));
  for (const [n, pts] of [4, 6].entries()) assert.ok(rows[n + 3]!.startsWith(`[showinfo] n:${n} pts:${pts} pts_time:${pts / 4} `), stderr);
});

for (const option of ["invalid", "3", "-2", "range=", "mode=full", "full:limited", "full:enable=0"]) {
  it(`rejects invalid setrange ${option} before replacing output`, async () => {
    const { result, stderr, output } = await run(Buffer.alloc(4), "2x2", `setrange=${option}`);
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes("setrange"), stderr);
    assert.equal(output.toString(), "KEEP");
  });
}

it("charges diagnostics and pixel work before replacing output", async () => {
  for (const limits of [{ maxOutputBytes: 300 }, { maxPixelsPerFrame: 1 }, { maxMemoryBytes: 1 }]) {
    const { result, stderr, output } = await run(Buffer.alloc(8), "2x2", "setrange=limited,showinfo", { limits });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes(Object.keys(limits)[0]!), stderr);
    assert.equal(output.toString(), "KEEP");
  }
});

it("honors cancellation while reporting range diagnostics", async () => {
  const controller = new AbortController();
  await assert.rejects(run(Buffer.alloc(8), "2x2", "setrange=limited,showinfo", undefined, false, controller, true),
    error => error === controller.signal.reason);
});

it("retains only frame descriptors and preserves decoded pixel accounting", async () => {
  const input = Buffer.alloc(32 * 32 * 4);
  const metrics: Parameters<NonNullable<FfmpegCommandsOptions["onMetrics"]>>[0][] = [];
  for (const filter of ["null", "setrange=limited"]) {
    const { result, stderr, output } = await run(input, "32x32", filter, { onMetrics: value => { metrics.push(value); } });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, input);
  }
  assert.equal(metrics.length, 2);
  assert.equal(metrics[1]!.decodedFrames, metrics[0]!.decodedFrames);
  const extra = metrics[1]!.peakMemoryBytes - metrics[0]!.peakMemoryBytes;
  assert.ok(extra > 0 && extra < input.length, `extra retained memory: ${extra}`);
});

it("keeps replay lazy through setrange until downstream trim", async () => {
  const input = Buffer.from([0, 16, 235, 255]);
  const { result, stderr, output } = await run(input, "2x2",
    "loop=loop=-1:size=1,setrange=limited,trim=end_frame=2,showinfo=0");
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, Buffer.concat([input, input]));
  assert.equal(stderr.split("color_range:tv").length - 1, 2);
});

it("retains range metadata across graph segments without changing sibling branches", async () => {
  const input = Buffer.from([0, 16, 235, 255]);
  const { result, stderr, output } = await run(input, "2x2", "split[a][b];[a]setrange=limited[mid];[mid]showinfo=0[left];[b]showinfo=0[right];[left][right]hstack", undefined, true);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, Buffer.from([0, 16, 0, 16, 235, 255, 235, 255]));
  const colors = stderr.split("\n").filter(line => line.startsWith("[showinfo] color_range:"));
  assert.deepEqual(colors.map(line => line.split(" ")[1]), ["color_range:tv", "color_range:pc"]);
});

import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createSyntheticMp4, parseMp4, serializeMp4 } from "@poe-code/mp4-ast";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/showinfo-color.json" with { type: "json" };

const color = "[showinfo] color_range:pc color_space:unknown color_primaries:unknown color_trc:unknown";

async function run(input: Buffer, size: string, filter = "showinfo", options?: FfmpegCommandsOptions,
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
      if (cancelOnFrame && text.startsWith("[showinfo] n:")) controller.abort(new Error("stop showinfo"));
    } }
  }, volume);
  return { result, stderr, output: volume.readFileSync("/out") };
}

// FFmpeg 7.0.2 recordings: a shrinking white rectangle, unchanged raw bytes,
// and one color descriptor immediately after each frame's statistics.
for (const { width, height, statistics } of cases) {
  it(`reports recorded showinfo colors and statistics for ${width}x${height}/${statistics.length}`, async () => {
    const input = Buffer.alloc(width * height * statistics.length);
    for (let n = 0; n < statistics.length; n++) {
      for (let y = 4; y < height - 4; y++) input.fill(200, n * width * height + y * width + 4 + n, n * width * height + y * width + width - 4);
    }
    const { result, stderr, output } = await run(input, `${width}x${height}`);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, input);
    assert.deepEqual(stderr.trim().split("\n").slice(2), statistics.flatMap((stats, n) => [
      `[showinfo] n:${n} pts:${n} pts_time:${n / 4} duration:1 duration_time:0.25 fmt:gray cl:unspecified sar:0/1 s:${width}x${height} i:P iskey:1 type:I checksum:${stats}`,
      color
    ]));
  });
}

it("reports color without checksums in a graph and preserves selected timestamps", async () => {
  const input = Buffer.from(Array.from({ length: 12 }, (_, i) => i));
  const { result, stderr, output } = await run(input, "2x2", "framestep=2,setpts=PTS+4,showinfo=checksum=0", undefined, true);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, Buffer.concat([input.subarray(0, 4), input.subarray(8)]));
  assert.deepEqual(stderr.trim().split("\n").slice(2), [4, 6].flatMap((pts, n) => [
    `[showinfo] n:${n} pts:${pts} pts_time:${pts / 4} duration:0 duration_time:0 fmt:gray cl:unspecified sar:0/1 s:2x2 i:P iskey:1 type:I`,
    color
  ]));
});

it("charges the color line to the diagnostic byte budget before replacing output", async () => {
  const input = Buffer.alloc(4);
  const control = await run(input, "2x2");
  assert.equal(control.result.exitCode, 0, control.stderr);
  const maxOutputBytes = control.stderr.indexOf(color);
  assert.ok(maxOutputBytes > 0, control.stderr);
  const { result, stderr, output } = await run(input, "2x2", "showinfo", { limits: { maxOutputBytes } });
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("maxOutputBytes"), stderr);
  assert.equal(output.toString(), "KEEP");
});

it("honors cancellation between frame statistics and color diagnostics", async () => {
  const controller = new AbortController();
  await assert.rejects(run(Buffer.alloc(8), "2x2", "showinfo", undefined, false, controller, true),
    error => error === controller.signal.reason);
});

it("keeps pixel and memory limits without allocating another clip for descriptors", async () => {
  const input = Buffer.alloc(16);
  const metrics: Parameters<NonNullable<FfmpegCommandsOptions["onMetrics"]>>[0][] = [];
  for (const filter of ["null", "showinfo"]) {
    const { result, stderr } = await run(input, "4x4", filter, { onMetrics: value => { metrics.push(value); } });
    assert.equal(result.exitCode, 0, stderr);
  }
  assert.equal(metrics.length, 2);
  assert.equal(metrics[1]!.peakMemoryBytes, metrics[0]!.peakMemoryBytes);
  assert.equal(metrics[1]!.currentMemoryBytes, metrics[0]!.currentMemoryBytes);
  assert.equal(metrics[1]!.decodedFrames, metrics[0]!.decodedFrames);
  for (const limits of [{ maxPixelsPerFrame: 15 }, { maxMemoryBytes: 16 }]) {
    const { result, stderr, output } = await run(input, "4x4", "showinfo", { limits });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes(Object.keys(limits)[0]!), stderr);
    assert.equal(output.toString(), "KEEP");
  }
});

it("reports retained container colors in simple and split filter graphs", async () => {
  const original = parseMp4(createSyntheticMp4({ width: 16, height: 16, frameCount: 1, includeAudio: false }));
  const input = Buffer.from(serializeMp4({ ...original, tracks: original.tracks.map(track => ({ ...track,
    codecDescriptions: track.codecDescriptions.map(codec => ({ ...codec,
      colorMetadata: { primaries: 9, transfer: 16, matrix: 9, range: 2 }
    }))
  })) }));
  for (const graph of [false, true]) {
    const volume = Volume.fromJSON({ "/in.mp4": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: ["-v", "info", "-i", "/in.mp4",
        ...(graph ? ["-filter_complex", "[0:v]split[a][b];[a]showinfo[left];[left][b]hstack[out]", "-map", "[out]"] : ["-vf", "showinfo"]),
        "-f", "null", "-"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(stderr.split("\n").filter(line => line.startsWith("[showinfo] color_")), [
      "[showinfo] color_range:pc color_space:bt2020nc color_primaries:bt2020 color_trc:smpte2084"
    ]);
  }
});

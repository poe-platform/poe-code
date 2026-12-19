import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { encodeWav } from "@poe-code/audio-ast";
import { createFfmpegCommand, createFfprobeCommand, evalSyncFfprobe } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import { createHash } from "node:crypto";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { measureEbur128 } from "./audio-ebur128.js";
import { createEbur128Video, parseEbur128VideoOptions } from "./ebur128-video.js";
import reference from "./ebur128-video-reference.json" with { type: "json" };

it("exposes the second ebur128 pad as unchanged stereo audio", async () => {
  for (const value of [1000, 2000]) {
    const channel = new Float64Array(48000).fill(value / 32768);
    const volume = Volume.fromJSON({ "/in.wav": Buffer.from(encodeWav({ sampleRate: 48000, channels: [channel, channel] })) });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-y", "-i", "/in.wav", "-filter_complex", "[0:a]ebur128=video=1[v][out];[v]nullsink", "-map", "[out]", "-f", "s16le", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out") as Buffer;
    assert.equal(output.length, 192000);
    for (let i = 0; i < output.length; i += 2) assert.equal(output.readInt16LE(i), value);
  }
});


const tones = [8000, 4000].map(peak => Float64Array.from({ length: 168000 }, (_, i) => (i % 48 < 24 ? peak : -peak) / 32768));
for (const fixture of reference.cases) {
  it(`matches native meter frames, dimensions and timestamps: ${fixture.options || "defaults"}`, async () => {
    const options = `video=1${fixture.options}`;
    const budget = new MediaBudgetTracker();
    const meter = createEbur128Video(parseEbur128VideoOptions(options), budget);
    for await (const report of measureEbur128(tones, 48000, 3, options, budget, 0, undefined, undefined, 0, undefined, meter.render)) void report;
    assert.equal(meter.track.width, fixture.width);
    assert.equal(meter.track.height, fixture.height);
    assert.deepEqual(meter.track.decodedVideoFrames.map(frame => createHash("sha256").update(frame.data).digest("hex")), fixture.hashes);
    assert.deepEqual(meter.track.decodedVideoFrames.map(frame => frame.ptsSeconds), Array.from({ length: 35 }, (_, n) => (n + 1) / 10));
    assert.ok(meter.track.decodedVideoFrames.every(frame => frame.durationSeconds === 0.1));
    assert.equal(budget.getStats().decodedFrames, 35);
  });
}

const commandTones = tones.map(channel => channel.subarray(0, 19200));

async function command(args: string[], options: Parameters<typeof createFfmpegCommand>[0] = {}, signal = new AbortController().signal) {
  const volume = Volume.fromJSON({ "/in.wav": Buffer.from(encodeWav({ sampleRate: 48000, channels: commandTones })) });
  let stderr = "", stdout = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    args: ["-y", "-i", "/in.wav", ...args], cwd: "/", env: {}, signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  return { ...result, stderr, stdout, volume };
}

it("routes video through downstream filters and preserves shifted audio timestamps", async () => {
  const result = await command(["-filter_complex", "[0:a]asetpts=PTS+2/TB,ebur128=video=1[v][a];[a]anullsink;[v]showinfo[out]",
    "-map", "[out]", "-fps_mode", "passthrough", "-pix_fmt", "rgba", "-f", "rawvideo", "/out"]);
  assert.equal(result.exitCode, 0, result.stderr);
  const data = result.volume.readFileSync("/out") as Buffer;
  const size = 640 * 480 * 4;
  assert.equal(data.length, size * 4);
  assert.deepEqual(Array.from({ length: 4 }, (_, i) => createHash("sha256").update(data.subarray(i * size, (i + 1) * size)).digest("hex")), reference.cases[0]!.hashes.slice(0, 4));
  const frames = result.stderr.split("\n").filter(line => line.startsWith("[showinfo] n:"));
  assert.equal(frames.length, 4);
  for (const [i, frame] of frames.entries()) assert.ok(frame.includes(`pts_time:${(i + 21) / 10} `), frame);
});

it("maps both pads to separate outputs", async () => {
  const result = await command(["-filter_complex", "[0:a]ebur128=video=1[v][a]", "-map", "[v]",
    "-frames:v", "1", "/out.png", "-map", "[a]", "-f", "s16le", "/out.pcm"]);
  assert.equal(result.exitCode, 0, result.stderr);
  const pcm = result.volume.readFileSync("/out.pcm") as Buffer;
  assert.equal(pcm.length, commandTones[0]!.length * 4);
  for (let i = 0; i < commandTones[0]!.length; i++) {
    assert.equal(pcm.readInt16LE(i * 4), tones[0]![i]! * 32768);
    assert.equal(pcm.readInt16LE(i * 4 + 2), tones[1]![i]! * 32768);
  }
  assert.ok(result.volume.readFileSync("/out.png").length > 0);
});

it("keeps audio-only display settings inactive and supports the one-pad graph", async () => {
  const result = await command(["-filter_complex", "[0:a]ebur128=video=0:meter=18:gauge=s:size=640x480[out]",
    "-map", "[out]", "-f", "s16le", "/out"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.volume.readFileSync("/out").length, 19200 * 4);
});

for (const [graph, error] of [
  ["[0:a]ebur128=video=1[v]", "output label count"],
  ["[0:a]ebur128=video=0[v][a];[a]anullsink", "output label count"],
  ["[0:a]ebur128=video=1[v][a]", "unconnected output"],
  ["[0:a]ebur128=video=1:size=320x240[v][a];[a]anullsink", "minimum video size"],
  ["[0:a]ebur128=video=1:meter=19[v][a];[a]anullsink", "invalid meter"],
  ["[0:a]ebur128=video=1:gauge=bogus[v][a];[a]anullsink", "ebur128"],
] as const) {
  it(`rejects an invalid meter graph: ${graph}`, async () => {
    const result = await command(["-filter_complex", graph, "-map", "[v]", "-f", "rawvideo", "/out"]);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes(error), result.stderr);
    assert.equal(result.volume.existsSync("/out"), false);
  });
}

const measurement = { time: 0.1, momentary: -20, shortterm: -30, integrated: -25, range: 1, target: -23, offset: 0, relative: false };
for (const [limits, error] of [
  [{ maxPixelsPerFrame: 1 }, "maxPixelsPerFrame"],
  [{ maxMemoryBytes: 1 }, "maxMemoryBytes"],
  [{ maxFrames: 0 }, "maxFrames"]
] as const) {
  it(`charges meter frames before allocation: ${error}`, async () => {
    const budget = new MediaBudgetTracker(limits);
    const meter = createEbur128Video(parseEbur128VideoOptions("video=1"), budget);
    await assert.rejects(meter.render(measurement), error => error instanceof Error && error.message.includes(Object.keys(limits)[0]!));
    assert.equal(meter.track.decodedVideoFrames.length, 0);
  });
}

it("honors cancellation during meter rendering and retains the cancellation reason", async () => {
  const controller = new AbortController();
  const meter = createEbur128Video(parseEbur128VideoOptions("video=1"), new MediaBudgetTracker(), controller.signal);
  const rendering = meter.render(measurement);
  const reason = new Error("stop meter");
  controller.abort(reason);
  await assert.rejects(rendering, error => error === reason);
  assert.equal(meter.track.decodedVideoFrames.length, 0);
});

it("shares one meter evaluation when both pads feed the same output", async () => {
  const result = await command(["-filter_complex", "[0:a]ebur128=video=1[v][a]",
    "-map", "[v]", "-map", "[a]", "-f", "null", "-"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr.split("Summary:").length - 1, 1);
});

it("does not invent a video frame for audio shorter than 100 ms", async () => {
  const budget = new MediaBudgetTracker();
  const meter = createEbur128Video(parseEbur128VideoOptions("video=1"), budget);
  for await (const report of measureEbur128([new Float64Array(4799)], 48000, 4, "video=1", budget, 0,
    undefined, undefined, 0, undefined, meter.render)) void report;
  assert.equal(meter.track.decodedVideoFrames.length, 0);
});

it("rejects a frame-budget overflow before publishing either pad", async () => {
  const result = await command(["-filter_complex", "[0:a]ebur128=video=1[v][a];[v]nullsink",
    "-map", "[a]", "-f", "s16le", "/out"], { limits: { maxFrames: 1 } });
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes("maxFrames"), result.stderr);
  assert.equal(result.volume.existsSync("/out"), false);
});

it("honors command cancellation without publishing the audio output", async () => {
  const reason = new Error("cancel meter command");
  await assert.rejects(command(["-filter_complex", "[0:a]ebur128=video=1[v][a];[v]nullsink",
    "-map", "[a]", "-f", "s16le", "/out"], {}, AbortSignal.abort(reason)), error => error === reason);
});

for (const [name, definition] of [["ffmpeg", createFfmpegCommand], ["ffprobe", createFfprobeCommand]] as const) {
  it(`lists the dynamic ebur128 pads through the asynchronous ${name} command`, async () => {
    let output = "";
    const result = await executeWithVolume(definition(), {
      args: ["-filters"], cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stderr: { async write() {} },
      stdout: { async write(bytes: Uint8Array) { output += new TextDecoder().decode(bytes); } }
    } as never, Volume.fromJSON({}));
    assert.equal(result.exitCode, 0);
    const entry = output.split("\n").map(line => line.trim().split(" ").filter(Boolean)).find(([filter]) => filter === "ebur128");
    assert.equal(entry?.[1], "A->N");
  });
}
it("lists the same ebur128 pads through synchronous ffprobe", () => {
  const output = evalSyncFfprobe(undefined, ["-filters"]);
  const entry = output!.split("\n").map(line => line.trim().split(" ").filter(Boolean)).find(([filter]) => filter === "ebur128");
  assert.equal(entry?.[1], "A->N");
});

it("carries downstream video dimensions into the output stream", async () => {
  const result = await command(["-filter_complex", "[0:a]ebur128=video=1[v][a];[a]anullsink;[v]scale=320:240[out]",
    "-map", "[out]", "-f", "framecrc", "/out"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(String(result.volume.readFileSync("/out", "utf8")).includes("#dimensions 0: 320x240"));
});

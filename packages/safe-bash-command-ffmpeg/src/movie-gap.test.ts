import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegLimits } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 results: two gray streams, with a gap in stream zero.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/movie-gap.json.gz", import.meta.url))).toString()) as {
  name: string; args: string[]; inputHex: string; secondHex?: string; limits: FfmpegLimits;
  expectedHex: string; expectedPTSSeconds: number[];
}[];

for (const entry of cases) {
  it(`preserves movie pixels and timestamps: ${entry.name}`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from(entry.inputHex, "hex"),
      ...(entry.secondHex ? { "/in2": Buffer.from(entry.secondHex, "hex") } : {}) });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ limits: entry.limits }), {
      command: "ffmpeg", args: entry.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), entry.expectedHex);
    const pts = stderr.split("\n").filter(line => line.startsWith("[showinfo] n:"))
      .map(line => Number(line.split("pts_time:")[1]!.split(" ")[0]));
    assert.deepEqual(pts, entry.expectedPTSSeconds);
  });
}

async function run(args: string[], options: Parameters<typeof createFfmpegCommand>[0] = {}, signal = new AbortController().signal, checkBudget?: () => void) {
  const volume = Volume.fromJSON({ "/in": Buffer.from(cases[0]!.inputHex, "hex"), "/out": "KEEP" });
  let stderr = "";
  const execution = executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args: ["-y", ...args], cwd: "/", env: {}, signal,
    ...(checkBudget ? { checkBudget } : {}),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { volume, execution, stderr: () => stderr };
}

for (const [limit, value] of [
  ["maxInputBytes", 949], ["maxMemoryBytes", 1900], ["maxFrames", 7],
  ["maxPixelsPerFrame", 63], ["maxOutputBytes", 255], ["maxSamplesPerTrack", 3]
] as const) {
  it(`bounds movie ${limit} before publishing output`, async () => {
    const result = await run(cases[0]!.args, { limits: { [limit]: value } });
    assert.equal((await result.execution).exitCode, 1);
    assert.ok(result.stderr().includes(limit === "maxInputBytes" ? "EFBIG" : limit), result.stderr());
    assert.equal(result.volume.readFileSync("/out").toString(), "KEEP");
  });
}

it("charges four decoded and four emitted frames", async () => {
  let decoded = 0;
  const result = await run(cases[0]!.args, { limits: { maxFrames: 8 }, onMetrics: metrics => { decoded = metrics.decodedFrames; } });
  assert.equal((await result.execution).exitCode, 0, result.stderr());
  assert.equal(decoded, 8);
});

for (const [threshold, expected] of [
  [0.25, [0, 0.25, 0.25, 0.5]], [1.25, [0, 0.25, 1.5, 1.75]], [1.249, [0, 0.25, 0.25, 0.5]], ["500ms", [0, 0.25, 0.25, 0.5]]
] as const) {
  it(`repairs only jumps strictly above ${threshold} seconds`, async () => {
    const args = cases[0]!.args.map(arg => arg.replace("discontinuity=0", `discontinuity=${threshold}`));
    const result = await run(args);
    assert.equal((await result.execution).exitCode, 0, result.stderr());
    const pts = result.stderr().split("\n").filter(line => line.startsWith("[showinfo] n:"))
      .map(line => Number(line.split("pts_time:")[1]!.split(" ")[0]));
    assert.deepEqual(pts, expected);
  });
}

for (const [source, message] of [
  ["movie=filename=https\\\\://example.invalid/video", "local virtual filename"],
  ["movie=filename=pipe\\\\:0", "local virtual filename"],
  ["movie=filename=-", "local virtual filename"],
  ["movie=filename=/in:si=2", "Invalid video filter input"],
  ["movie=filename=/in:si=-2", "invalid si"],
  ["movie=filename=/in:discontinuity=-1", "invalid discontinuity"],
  ["movie=filename=/in:discontinuity=NaN", "invalid discontinuity"],
  ["movie=filename=/in:loop=0", "finite positive integer"]
]) {
  it(`rejects ${source}`, async () => {
    const args = cases[0]!.args.map(arg => arg.startsWith("movie=") ? `${source},showinfo[v]` : arg);
    const result = await run(args);
    if (source!.endsWith(":si=2")) {
      assert.equal((await result.execution).exitCode, 1);
      assert.ok(result.stderr().includes(message!), result.stderr());
    } else await assert.rejects(result.execution, error => error instanceof Error && error.message.includes(message!));
    assert.equal(result.volume.readFileSync("/out").toString(), "KEEP");
  });
}

for (const feature of ["filterGraph", "videoTranscode"] as const) {
  it(`respects disabled ${feature} for source-only movie graphs`, async () => {
    const result = await run(cases[0]!.args, { features: { [feature]: false } });
    assert.equal((await result.execution).exitCode, 1);
    assert.ok(result.stderr().includes("disabled"), result.stderr());
  });
}

it("honors cancellation during movie processing without publishing output", async () => {
  const controller = new AbortController();
  const reason = new Error("stop movie");
  let checks = 0;
  const result = await run(cases[0]!.args, {}, controller.signal, () => {
    if (++checks === 5) setImmediate(() => controller.abort(reason));
  });
  await assert.rejects(result.execution, error => error === reason);
  assert.ok(checks >= 5);
  assert.equal(result.volume.readFileSync("/out").toString(), "KEEP");
});

it("propagates caller CPU rejection during movie processing", async () => {
  const reason = new Error("movie CPU budget exhausted");
  let checks = 0;
  const result = await run(cases[0]!.args, {}, undefined, () => { if (++checks === 8) throw reason; });
  await assert.rejects(result.execution, error => error === reason);
  assert.equal(result.volume.readFileSync("/out").toString(), "KEEP");
});

it("retains gap correction when movie loops back to earlier timestamps", async () => {
  const args = cases[0]!.args.map(arg => arg.replace("discontinuity=0", "discontinuity=0.5:loop=2"));
  const result = await run(args);
  assert.equal((await result.execution).exitCode, 0, result.stderr());
  const pts = result.stderr().split("\n").filter(line => line.startsWith("[showinfo] n:"))
    .map(line => Number(line.split("pts_time:")[1]!.split(" ")[0]));
  assert.deepEqual(pts, [0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1]);
  assert.equal((result.volume.readFileSync("/out") as Buffer).toString("hex"), cases[0]!.expectedHex.repeat(2));
});

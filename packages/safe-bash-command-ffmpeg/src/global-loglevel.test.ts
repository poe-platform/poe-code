import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { encodeWav } from "@poe-code/audio-ast";
import { MediaBudgetTracker, parseWav } from "@poe-code/mp4-ast";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume, observeFiles } from "./test-filesystem.test.js";

const channels = [Float64Array.from([0.25, -0.25, 0.25, -0.25, 0.25, -0.25, 0.25, -0.25])];
const input = encodeWav({ sampleRate: 8000, channels });

async function run(before: string[], between: string[], after: string[],
  limits?: FfmpegCommandsOptions["limits"], signal = new AbortController().signal) {
  const volume = Volume.fromJSON({ "/in.wav": Buffer.from(input), "/first.wav": "KEEP", "/second.wav": "KEEP" });
  const operations: string[] = [];
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits }), {
    command: "ffmpeg", cwd: "/", env: {}, signal,
    args: ["-y", "-hide_banner", "-nostats", ...before, "-guess_layout_max", "0", "-i", "/in.wav",
      "-af", "volumedetect@first", "/first.wav", ...between,
      "-af", "volumedetect@second", "/second.wav", ...after],
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume, memory => observeFiles(memory, {
    read(path, bytes) { operations.push(`read ${path}`); return bytes; },
    create(path) { operations.push(`create ${path}`); },
    write(path) { operations.push(`write ${path}`); }
  }));
  assert.deepEqual(volume.readFileSync("/in.wav"), Buffer.from(input));
  return { ...result, stderr, operations, volume };
}

for (const [name, before, between, after, reports, severity] of [
  ["quiet before input", ["-loglevel", "quiet"], [], [], false, false],
  ["quiet between outputs", [], ["-loglevel", "quiet"], [], false, false],
  ["quiet after outputs", [], [], ["-loglevel", "quiet"], false, false],
  ["verbose with level prefixes", ["-loglevel", "level+verbose"], [], [], true, true],
  ["trailing verbose override", ["-v", "quiet"], [], ["-v", "level+verbose"], true, true],
  ["flag-only preserves quiet", ["-v", "quiet"], [], ["-v", "+level"], false, true],
  ["severity survives output boundary", ["-v", "+level"], ["-v", "verbose"], [], true, true],
  ["trailing flag clears severity", ["-v", "level+verbose"], [], ["-v", "-level"], true, false]
] as const) {
  it(`shares global logging across outputs: ${name}`, async () => {
    const result = await run([...before], [...between], [...after]);
    assert.equal(result.exitCode, 0, result.stderr);
    const measurements = ["n_samples: 0", "n_samples: 8", "mean_volume: -12.0 dB", "max_volume: -12.0 dB"];
    assert.equal(result.stderr, reports ? ["first", "second"].map(name => measurements.map(line =>
      `[volumedetect@${name}] ${severity ? "[info] " : ""}${line}\n`).join("")).join("") : "");
    for (const path of ["/first.wav", "/second.wav"]) {
      const audio = parseWav(result.volume.readFileSync(path) as Buffer).tracks[0]!.decodedAudio!;
      assert.equal(audio.sampleRate, 8000);
      assert.deepEqual(audio.channelData.map(channel => Array.from(channel)), channels.map(channel => Array.from(channel)));
      assert.ok(result.operations.includes(`write ${path}`));
    }
    assert.equal(result.operations.filter(operation => operation === "read /in.wav").length, 1);
  });
}

it("rejects invalid trailing parser options before media allocation and destination mutation", async t => {
  const allocate = t.mock.method(MediaBudgetTracker.prototype, "allocateMemory");
  const result = await run(["-v", "quiet"], [], ["-stats_period", "0"]);
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes("stats_period must be positive"));
  assert.deepEqual(result.operations, []);
  assert.equal(allocate.mock.callCount(), 0);
  assert.equal(result.volume.readFileSync("/first.wav", "utf8"), "KEEP");
  assert.equal(result.volume.readFileSync("/second.wav", "utf8"), "KEEP");
});

for (const limit of ["maxInputBytes", "maxOutputBytes", "maxMemoryBytes"] as const) {
  it(`retains ${limit} with quiet logging across outputs`, async () => {
    const result = await run([], [], ["-v", "quiet"], { [limit]: 1 });
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes(limit === "maxInputBytes" ? "EFBIG" : limit), result.stderr);
    assert.equal(result.volume.readFileSync("/second.wav", "utf8"), "KEEP");
  });
}

it("retains cancellation with trailing quiet logging", async () => {
  await assert.rejects(run([], [], ["-v", "quiet"], undefined, AbortSignal.abort(new Error("cancelled"))),
    { message: "cancelled" });
});

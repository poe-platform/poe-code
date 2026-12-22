import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 YUV444 at widths 16, 24 and 32 (4/3 fps),
// and opaque RGBA default/nearest controls (4/5 fps).
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/overlay-nearest.json.gz", import.meta.url))).toString()) as {
  name: string; args: string[]; files: Record<string, string>; expectedHex: string;
}[];

async function run(fixture = cases[0]!, options?: FfmpegCommandsOptions, signal = new AbortController().signal) {
  const files = Object.fromEntries(Object.entries(fixture.files).map(([path, hex]) => [`/${path}`, Buffer.from(hex, "hex")]));
  const volume = Volume.fromJSON({ ...files, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args: [...fixture.args, "-y"], cwd: "/", env: {}, signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume).catch(error => {
    assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
    throw error;
  });
  for (const [path, bytes] of Object.entries(files)) assert.deepEqual(volume.readFileSync(path), bytes);
  return { result, stderr, volume };
}

for (const fixture of cases) {
  it(`matches recorded overlay timestamp selection: ${fixture.name}`, async () => {
    const { result, stderr, volume } = await run(fixture);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out") as Buffer;
    assert.equal(output.length, fixture.expectedHex.length / 2);
    assert.equal(output.toString("hex") === fixture.expectedHex, true, "all recorded pixels match");
  });
}

for (const [fixture, from, to] of [
  [cases[0]!, "nearest", "1"],
  [cases[3]!, "default", "0"],
  [cases[3]!, "default", ""]
] as const) {
  it(`accepts overlay timestamp mode ${to || "omitted"}`, async () => {
    const args = fixture.args.map(arg => arg.replace(`:ts_sync_mode=${from}`, to ? `:ts_sync_mode=${to}` : ""));
    const { result, stderr, volume } = await run({ ...fixture, args });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal((volume.readFileSync("/out") as Buffer).toString("hex") === fixture.expectedHex, true);
  });
}

for (const mode of ["unknown", "2", "-1", ""]) {
  it(`rejects invalid overlay timestamp mode ${JSON.stringify(mode)} without replacing output`, async () => {
    const fixture = cases[0]!;
    const args = fixture.args.map(arg => arg.replace("ts_sync_mode=nearest", `ts_sync_mode=${mode}`));
    const { result, stderr, volume } = await run({ ...fixture, args });
    assert.notEqual(result.exitCode, 0);
    assert.match(stderr, /ts_sync_mode/);
    assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
  });
}

for (const limits of [{ maxFrames: 12 }, { maxPixelsPerFrame: 255 }, { maxMemoryBytes: 1 }, { maxOutputBytes: 3839 }]) {
  it(`bounds nearest overlay ${Object.keys(limits)[0]}`, async () => {
    const { result, stderr, volume } = await run(cases[0], { limits });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes(Object.keys(limits)[0]!), stderr);
    assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
  });
}

it("honors nearest overlay CPU limits", async () => {
  await assert.rejects(run(cases[0], { limits: { maxCpuMs: -1 } }), /maxCpuMs/);
});

it("honors cancellation before nearest overlay execution", async () => {
  const reason = new Error("cancel nearest overlay");
  await assert.rejects(run(cases[0], {}, AbortSignal.abort(reason)), error => error === reason);
});

for (const [fixture, decodedInputs] of [[cases[0]!, 8], [cases[4]!, 13]] as const) {
  it(`honors cancellation during nearest overlay composition: ${fixture.name}`, async t => {
    const controller = new AbortController();
    const reason = new Error("cancel nearest composition");
    const recordFrame = MediaBudgetTracker.prototype.recordFrame;
    t.mock.method(MediaBudgetTracker.prototype, "recordFrame", function (this: MediaBudgetTracker, width: number, height: number) {
      recordFrame.call(this, width, height);
      if (this.getStats().decodedFrames === decodedInputs + 1) queueMicrotask(() => controller.abort(reason));
    });
    await assert.rejects(run(fixture, {}, controller.signal), error => error === reason);
  });
}

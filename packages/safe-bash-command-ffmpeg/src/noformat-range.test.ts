import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createCommandArguments } from "safe-bash-contracts";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./noformat-range-cases.json" with { type: "json" };

// Recorded with FFmpeg 7.0.2, including unchanged planar samples at three sizes.
for (const fixture of cases) {
  it(fixture.name, async () => {
    const files = Object.fromEntries(Object.entries(fixture.files).map(([path, hex]) =>
      [`/${path}`, Buffer.from(hex, "hex")]));
    const volume = Volume.fromJSON(files);
    const errors: Uint8Array[] = [];
    const argumentValues = createCommandArguments(fixture.args);
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: argumentValues.args, argumentValues,
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
    assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), fixture.hex);
    for (const [path, bytes] of Object.entries(files)) assert.deepEqual(volume.readFileSync(path), bytes);
  });
}

async function run(filter: string, options?: FfmpegCommandsOptions, controller = new AbortController(), cancel = false) {
  const fixture = cases[0]!;
  const volume = Volume.fromJSON({ "/0": Buffer.from(fixture.files["0"], "hex"), "/out": "KEEP" });
  const args = [...fixture.args, "-y"];
  args[args.indexOf("-filter_complex") + 1] = `[0:v]${filter}[v]`;
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args, cwd: "/", env: {}, signal: controller.signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) {
      const text = new TextDecoder().decode(bytes);
      stderr += text;
      if (cancel && text.startsWith("[showinfo] n:")) controller.abort(new Error("stop range negotiation"));
    } }
  }, volume);
  return { result, stderr, output: volume.readFileSync("/out") };
}

for (const limits of [{ maxPixelsPerFrame: 1 }, { maxMemoryBytes: 1 }, { maxFrames: 1 }]) {
  it(`preserves output when range negotiation exceeds ${Object.keys(limits)[0]}`, async () => {
    const { result, stderr, output } = await run("noformat=color_ranges=pc", { limits });
    assert.notEqual(result.exitCode, 0, stderr);
    assert.ok(stderr.includes(Object.keys(limits)[0]!), stderr);
    assert.equal(output.toString(), "KEEP");
  });
}

it("retains eligible native planes without additional pixel memory", async () => {
  const metrics: Parameters<NonNullable<FfmpegCommandsOptions["onMetrics"]>>[0][] = [];
  for (const filter of ["null", "noformat=color_ranges=pc"]) {
    const { result, stderr, output } = await run(filter, { onMetrics: value => { metrics.push(value); } });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(output.toString("hex"), cases[0]!.hex);
  }
  assert.equal(metrics[1]!.decodedFrames, metrics[0]!.decodedFrames);
  assert.equal(metrics[1]!.peakMemoryBytes, metrics[0]!.peakMemoryBytes);
});

it("honors cancellation during downstream frame diagnostics", async () => {
  const controller = new AbortController();
  await assert.rejects(run("noformat=color_ranges=pc,showinfo=0", undefined, controller, true),
    error => error === controller.signal.reason);
});

for (const value of ["bogus", "pc|", "", "pc|tv|unknown"]) {
  it(`rejects invalid or exhausted color_ranges=${value}`, async () => {
    const { result, stderr, output } = await run(`noformat=color_ranges=${value}`);
    assert.notEqual(result.exitCode, 0, stderr);
    assert.ok(stderr.includes("noformat:"), stderr);
    assert.equal(output.toString(), "KEEP");
  });
}

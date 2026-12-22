import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recording: 8000 Hz mono PCM, 8448 bytes cycling from 0 to 255.
const input = Buffer.concat([
  Buffer.from("524946462421000057415645666d74201000000001000100401f0000803e0000020010006461746100210000", "hex"),
  Buffer.from(Array.from({ length: 8448 }, (_, i) => i % 256))
]);
const group = "type=iamf_audio_element:id=1:st=0,layer=ch_layout=mono";

async function run(output: string[], level = "error", limits?: FfmpegCommandsOptions["limits"],
  signal = new AbortController().signal, checkBudget?: () => void) {
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  let stdout = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits }), {
    command: "ffmpeg", cwd: "/", env: {}, signal, ...(checkBudget ? { checkBudget } : {}),
    args: ["-v", level, "-y", "-i", "/in", "-map", "0:a", "-c:a", "libopus", ...output],
    stdin: (async function* () {})(),
    stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
  assert.deepEqual(volume.readFileSync("/in"), input);
  assert.equal(stdout, "");
  return { ...result, stderr };
}

it("accepts the recorded mono IAMF null output and ordinary null control", async () => {
  for (const options of [[], ["-stream_group", group]]) {
    const result = await run([...options, "-f", "null", "/out"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
  }
});

it("reports the recorded IAMF group and mono layer at info level", async () => {
  const result = await run(["-stream_group", group, "-f", "null", "/out"], "info");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stderr.includes("Stream group #0:0: IAMF Audio Element:\n    Layer 0: mono\n"), result.stderr);
});

it("keeps stream groups scoped to their output and uses output stream indexes", async () => {
  const result = await run(["-f", "null", "/out", "-map", "0:a", "-map", "0:a", "-c:a", "libopus",
    "-stream_group", "st=1:id=2:type=iamf_audio_element,layer=ch_layout=mono", "-f", "null", "/out"], "info");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stderr.includes("Stream group #1:0: IAMF Audio Element:"), result.stderr);
  assert.ok(!result.stderr.includes("Stream group #0:"), result.stderr);
});

for (const invalid of [
  group.replace("st=0", "st=1"), group.replace("st=0", "st=-1"),
  group.replace("id=1", "id=bad"), group.replace("st=0", "st="),
  group.replace("st=0", "st=0:st=0"), group.replace("mono", "stereo"),
  group.replace("iamf_audio_element", "iamf_mix_presentation"),
  group + ":unknown=1", "type=iamf_audio_element:id=1:st=0"
]) {
  it(`rejects unsupported or invalid stream grouping: ${invalid}`, async () => {
    const result = await run(["-stream_group", invalid, "-f", "null", "/out"]);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("stream_group"), result.stderr);
  });
}

it("rejects a mono group when its selected output stream is stereo", async () => {
  const result = await run(["-ac", "2", "-stream_group", group, "-f", "null", "/out"]);
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes("mono"), result.stderr);
});

it("does not claim encoded IAMF output", async () => {
  const result = await run(["-stream_group", group, "-f", "wav", "/out"]);
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes("null"), result.stderr);
});

it("preserves cancellation and caller CPU rejection", async () => {
  const args = ["-stream_group", group, "-f", "null", "/out"];
  await assert.rejects(run(args, "info", undefined, AbortSignal.abort(new Error("cancelled"))), { message: "cancelled" });
  await assert.rejects(run(args, "info", undefined, undefined, () => { throw new Error("CPU exhausted"); }), { message: "CPU exhausted" });
});

for (const limit of ["maxMemoryBytes", "maxOutputBytes"] as const) {
  it(`bounds IAMF group reporting with ${limit}`, async () => {
    const result = await run(["-stream_group", group, "-f", "null", "/out"], "info", { [limit]: 1 });
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes(limit), result.stderr);
  });
}

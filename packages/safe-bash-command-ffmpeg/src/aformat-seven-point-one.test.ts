import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseWav } from "@poe-code/mp4-ast";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 and 5.1.4 agree: SL/SR mix into BL/BR with the double geometric
// coefficient, and FL/FR/FC/LFE pass unchanged.
const gains = [
  [1, 0, 0, 0, 0, 0], [0, 1, 0, 0, 0, 0],
  [0, 0, 1, 0, 0, 0], [0, 0, 0, 1, 0, 0],
  [0, 0, 0, 0, 1, 0], [0, 0, 0, 0, 0, 1],
  [0, 0, 0, 0, Math.SQRT1_2, 0], [0, 0, 0, 0, 0, Math.SQRT1_2]
];

for (const [frames, filter, wav] of [
  [65, "aformat=sample_fmts=dblp:channel_layouts=5.1", false],
  [257, "aformat=sample_fmts=dblp:channel_layouts=5.1", false],
  [1025, "aformat=sample_fmts=dblp:channel_layouts=5.1", false],
  [65, "aresample=ochl=5.1:osf=dblp", false],
  [65, "aresample=ochl=5.1:osf=dblp", true],
  [65, `pan=5.1|FL=FL|FR=FR|FC=FC|LFE=LFE|BL=BL+${Math.SQRT1_2}*SL|BR=BR+${Math.SQRT1_2}*SR`, false]
] as const) {
  it(`downmixes ${frames} isolated 7.1 frames with ${filter} (wav=${wav})`, async () => {
    const input = Buffer.alloc(frames * 8 * 8);
    const expected = Buffer.alloc(frames * 6 * 8);
    for (let frame = 0; frame < frames; frame++) {
      const speaker = frame % 8;
      const sample = frame % 2 === 0 ? -0.125 : 0.125;
      input.writeDoubleLE(sample, (frame * 8 + speaker) * 8);
      for (let channel = 0; channel < 6; channel++) {
        expected.writeDoubleLE(sample * gains[speaker]![channel]! + 0, (frame * 6 + channel) * 8);
      }
    }
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    let checks = 0;
    let metrics: Parameters<NonNullable<FfmpegCommandsOptions["onMetrics"]>>[0] | undefined;
    const result = await executeWithVolume(createFfmpegCommand({ onMetrics(value) { metrics = value; } }), {
      args: ["-v", "error", "-y", "-f", "f64le", "-ar", "8000", "-ac", "8",
        "-channel_layout", "7.1", "-i", "/in", "-af", filter,
        "-c:a", "pcm_f64le", "-f", wav ? "wav" : "f64le", "/out"],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      checkBudget() { checks++; },
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.ok(checks > 1);
    assert.ok(metrics && metrics.peakMemoryBytes >= expected.length);
    assert.ok(metrics.elapsedMs >= 0);
    const output = volume.readFileSync("/out") as Buffer;
    if (wav) {
      const audio = parseWav(output).tracks[0]!.decodedAudio!;
      assert.equal(audio.sampleRate, 8000);
      assert.equal(audio.channels, 6);
      assert.equal(audio.channelMask, 0x3f);
      for (let channel = 0; channel < 6; channel++) {
        assert.equal(audio.channelData[channel]!.length, frames);
        assert.deepEqual(Array.from(audio.channelData[channel]!),
          Array.from({ length: frames }, (_, frame) => expected.readDoubleLE((frame * 6 + channel) * 8)));
      }
    } else assert.deepEqual(output, expected);
    assert.deepEqual(volume.readFileSync("/in"), input);
  });
}

for (const stop of ["memory", "cpu", "cancel"] as const) {
  it(`preserves output when the 7.1 downmix reaches ${stop}`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.alloc(65 * 8 * 8), "/out": "KEEP" });
    const controller = new AbortController();
    const reason = new Error("cancel downmix");
    let checks = 0;
    let stderr = "";
    const limits = stop === "memory" ? { maxMemoryBytes: 1 } : stop === "cpu" ? { maxCpuMs: -1 } : {};
    const execution = executeWithVolume(createFfmpegCommand({ limits }), {
      args: ["-v", "error", "-y", "-f", "f64le", "-ar", "8000", "-ac", "8",
        "-channel_layout", "7.1", "-i", "/in", "-af",
        "aformat=sample_fmts=dblp:channel_layouts=5.1", "-f", "f64le", "/out"],
      command: "ffmpeg", cwd: "/", env: {}, signal: controller.signal,
      checkBudget() { if (++checks === 2 && stop === "cancel") controller.abort(reason); },
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    if (stop === "cancel") await assert.rejects(execution, error => error === reason);
    else if (stop === "cpu") await assert.rejects(execution, { limitName: "maxCpuMs" });
    else {
      assert.notEqual((await execution).exitCode, 0);
      assert.ok(stderr.includes("maxMemoryBytes"), stderr);
    }
    assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
  });
}

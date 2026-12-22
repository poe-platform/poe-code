import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { filterFft } from "./audio-afftfilt.js";
import { createFftWindow } from "./audio-afftfilt-window.js";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./fixtures/afftfilt-window-selection.json" with { type: "json" };

// FFmpeg 7.0.2: first 512 stereo PCM16 frames at 8 kHz from a 2048-frame
// recording. Each hop consumes 128 frames without lookahead beyond that hop.
for (const { name, id, sha256, pcm } of reference.windows) {
  it(`matches recorded afftfilt ${name} by name and ID ${id}`, async () => {
    let named: Buffer | undefined;
    for (const selector of [name, String(id)]) {
      const fs = Volume.fromJSON({ "/in": Buffer.from(reference.input, "base64") });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
          "-af", `afftfilt=real=re*0.75:imag=im*0.75:win_size=256:overlap=0.5:win_func=${selector}`,
          "-f", "s16le", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, fs);
      assert.equal(result.exitCode, 0, stderr);
      const output = fs.readFileSync("/out") as Buffer;
      assert.equal(output.length, 2048);
      assert.ok(output.some(byte => byte !== 0));
      if (pcm) {
        // FFT addition order can shift a sine sample across an integer tie.
        // Keep the native recording and bound every PCM sample to one LSB.
        const expected = Buffer.from(pcm, "base64");
        assert.equal(createHash("sha256").update(expected).digest("hex"), sha256);
        for (let i = 0; i < output.length; i += 2) {
          assert.ok(Math.abs(output.readInt16LE(i) - expected.readInt16LE(i)) <= 1, `${selector} sample ${i / 2}`);
        }
      } else assert.equal(createHash("sha256").update(output).digest("hex"), sha256, selector);
      if (named) assert.deepEqual(output, named);
      else named = output;
    }
  });
}

// Recorded from FFmpeg 7.0.2 window_func.h, including float32 square-root
// normalization. null records NaN from negative flat-top/Nuttall coefficients.
for (const { name, overlap, even, odd } of reference.windows) {
  it(`uses native ${name} coefficients and recommended overlap`, async () => {
    for (const [size, indices, values] of [
      [16, [0, 3, 7, 8, 12, 15], even], [17, [0, 4, 8, 12, 16], odd]
    ] as const) {
      const window = await createFftWindow(size, name, new MediaBudgetTracker());
      assert.deepEqual(indices.map(i => window[i]), values.map(value => value === null ? NaN : Math.fround(value)));
    }
    const result = await filterFft([new Float32Array(37).fill(0.25)], 8000,
      `afftfilt=win_size=16:win_func=${name}:overlap=1`, [], new MediaBudgetTracker());
    const hop = Math.trunc(Math.fround(16 * Math.fround(1 - Math.fround(overlap))));
    assert.equal(result.channels[0]!.length, 37);
    assert.deepEqual(result.frames.map(frame => frame.start),
      Array.from({ length: Math.ceil(37 / hop) }, (_, i) => i * hop));
  });
}

it("reserves window memory before allocation and checks CPU during Dolph construction", async () => {
  const filter = "afftfilt=win_size=131072:win_func=dolph";
  await assert.rejects(filterFft([], 8000, filter, [], new MediaBudgetTracker({ maxMemoryBytes: 64 })), /maxMemoryBytes/);
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 3) throw new Error("window CPU limit"); };
  await assert.rejects(filterFft([], 8000, filter, [], budget), /window CPU limit/);
  assert.equal(checks, 3);
});

it("allows cancellation during Dolph window construction", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel window construction");
  const pending = filterFft([], 8000, "afftfilt=win_size=131072:win_func=dolph", [],
    new MediaBudgetTracker(), controller.signal);
  controller.abort(reason);
  await assert.rejects(pending, error => error === reason);
});

it("retains native NaNs through function expressions for flat-top and Nuttall", async () => {
  for (const name of ["flattop", "nuttall"]) {
    const result = await filterFft([new Float32Array(32).fill(0.25)], 8000,
      `afftfilt=win_size=256:win_func=${name}:real=abs(re):imag=abs(im)`, [], new MediaBudgetTracker());
    assert.equal(result.channels[0]!.length, 32);
    assert.ok(result.channels[0]!.every(Number.isNaN));
  }
});

it("rejects unknown window names and out-of-range IDs", async () => {
  for (const selector of ["unknown", "-1", "21"]) {
    await assert.rejects(filterFft([], 8000, `afftfilt=win_func=${selector}`, [], new MediaBudgetTracker()),
      /unsupported option win_func/);
  }
});

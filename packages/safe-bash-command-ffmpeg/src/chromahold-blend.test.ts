import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createChromahold } from "./chromahold.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/chromahold-blend.json" with { type: "json" };

// Exact YUVA444P bytes recorded with single-thread FFmpeg 7.0.2.
for (const fixture of cases) {
  it(`matches native chroma attenuation: ${fixture.name}`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.inputHex, "hex") });
    const errors: Uint8Array[] = [];
    const result = await executeWithVolume(createFfmpegCommand({ limits: fixture.limits }), {
      args: fixture.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
    assert.deepEqual(volume.readFileSync("/out"), Buffer.from(fixture.outputHex, "hex"));
  });
}

const data = new Uint8Array(128 * 128 * 4).fill(100);
const frame = {
  width: 128, height: 128, data, ptsSeconds: 0, durationSeconds: 0.25, keyframe: true,
  native: { width: 128, height: 128, pixels: data.slice(), rgba: data, format: 79, colorspace: 5, fullRange: 0 }
};

it("charges both owned rasters, preserves input and timing, and allocates nothing for disabled frames", async () => {
  const bytes = data.byteLength * 2;
  const budget = new MediaBudgetTracker({ maxMemoryBytes: bytes });
  const filter = createChromahold("0x0040C0:0.125:0.5:1:enable=between(n,1,2)", "yuva444p", budget);
  assert.equal(await filter(frame, 0), frame);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
  const output = await filter(frame, 1);
  assert.notEqual(output.data, frame.data);
  assert.notEqual(output.native!.pixels, frame.native.pixels);
  assert.equal(output.native!.rgba, output.data);
  assert.equal(output.ptsSeconds, frame.ptsSeconds);
  assert.equal(output.durationSeconds, frame.durationSeconds);
  assert.equal(output.keyframe, frame.keyframe);
  assert.equal(budget.getStats().currentMemoryBytes, bytes);
  await assert.rejects(filter(frame, 2), { limitName: "maxMemoryBytes" });
  assert.equal(budget.getStats().currentMemoryBytes, bytes);
  assert.ok(frame.data.every(value => value === 100));
  assert.ok(frame.native.pixels.every(value => value === 100));
});

for (const cancel of [false, true]) {
  it(`interrupts chroma blending on ${cancel ? "cancellation" : "CPU exhaustion"} and releases memory`, async () => {
    const budget = new MediaBudgetTracker(), controller = new AbortController();
    const reason = new Error("stop chromahold");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === 3) {
        if (cancel) setImmediate(() => controller.abort(reason));
        else throw reason;
      }
    };
    await assert.rejects(createChromahold("0x0040C0:0.125:0.5:1", "yuva444p", budget, controller.signal)(frame, 0),
      error => error === reason);
    assert.ok(checks >= 3);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
    assert.ok(frame.native.pixels.every(value => value === 100));
  });
}

it("supports hard selection and RGB key colors without altering luma or alpha", async () => {
  const data = new Uint8Array(8);
  const frame = { width: 2, height: 1, data, ptsSeconds: 0, durationSeconds: 1, keyframe: true,
    native: { width: 2, height: 1, pixels: Uint8Array.from([16, 200, 85, 0, 255, 0, 0, 137]),
      rgba: data, format: 79, colorspace: 5, fullRange: 0 } };
  const output = await createChromahold("red:0.01:0", "yuva444p", new MediaBudgetTracker())(frame, 0);
  assert.deepEqual([...output.native!.pixels], [16, 200, 85, 128, 255, 128, 0, 137]);
});

it("rejects invalid options, unsupported formats, and stale native samples", async () => {
  for (const option of ["similarity=0", "blend=2", "blend=", "yuv=maybe", "unknown=1"]) {
    assert.throws(() => createChromahold(option, "yuva444p", new MediaBudgetTracker()), /chromahold/);
  }
  assert.throws(() => createChromahold("", "rgba", new MediaBudgetTracker()), /yuva444p/);
  await assert.rejects(createChromahold("", "yuva444p", new MediaBudgetTracker())({ ...frame, data: data.slice() }, 0), /retained/);
});

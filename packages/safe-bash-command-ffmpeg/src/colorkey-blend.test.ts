import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createColorkey } from "./colorkey.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/colorkey-blend.json" with { type: "json" };

// Exact RGBA bytes recorded with FFmpeg 7.0.2, including authored alpha.
for (const fixture of cases) {
  it(`matches native fractional alpha: ${fixture.name}`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.inputHex, "hex") });
    const errors: Uint8Array[] = [];
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: fixture.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
    assert.deepEqual(volume.readFileSync("/out"), Buffer.from(fixture.outputHex, "hex"));
  });
}

const frame = {
  width: 128, height: 128, data: new Uint8Array(128 * 128 * 4).fill(100),
  ptsSeconds: 0, durationSeconds: 0.25, keyframe: true
};

it("charges each owned frame and skips disabled frames without allocating", async () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: frame.data.byteLength });
  const filter = createColorkey("0x2040C0:0.125:0.5:enable=between(n,1,2)", "rgba", budget);
  assert.equal(await filter(frame, 0), frame);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
  const output = await filter(frame, 1);
  assert.notEqual(output.data, frame.data);
  assert.equal(budget.getStats().currentMemoryBytes, frame.data.byteLength);
  await assert.rejects(filter(frame, 2), { limitName: "maxMemoryBytes" });
  assert.equal(budget.getStats().currentMemoryBytes, frame.data.byteLength);
  assert.ok(frame.data.every(value => value === 100));
});

for (const cancel of [false, true]) {
  it(`interrupts blended pixels on ${cancel ? "cancellation" : "CPU exhaustion"}`, async () => {
    const budget = new MediaBudgetTracker(), controller = new AbortController();
    const reason = new Error("stop colorkey");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === 3) {
        if (cancel) setImmediate(() => controller.abort(reason));
        else throw reason;
      }
    };
    await assert.rejects(createColorkey("0x2040C0:0.125:0.5", "rgba", budget, controller.signal)(frame, 0),
      error => error === reason);
    assert.ok(checks >= 3);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
    assert.ok(frame.data.every(value => value === 100));
  });
}

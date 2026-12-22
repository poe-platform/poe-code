import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { Volume } from "memfs";
import { colormap } from "./colormap.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/colormap-patches.json.gz", import.meta.url))).toString())[2].case as {
  files: Record<string, string>; args: string[];
};
const argument = "patch_size=1x1:nb_patches=4:type=absolute:kernel=euclidean";
function frame(width: number, height: number, bytes = Buffer.alloc(width * height * 12)) {
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 0, durationSeconds: 0.25, keyframe: true,
    native: { rgba: data, pixels: bytes, width, height, format: 175, colorspace: 5, fullRange: 1 } };
}
const source = frame(5, 1, Buffer.from(fixture.files["/in2"]!, "hex"));
const target = frame(5, 1, Buffer.from(fixture.files["/in3"]!, "hex"));

for (const [name, limit] of Object.entries({ maxFrames: 0, maxPixelsPerFrame: 63, maxMemoryBytes: 1024, maxOutputBytes: 767 })) {
  it(`enforces colormap ${name} before replacing output`, async () => {
    const volume = Volume.fromJSON({ ...Object.fromEntries(Object.entries(fixture.files).map(([path, hex]) => [path, Buffer.from(hex, "hex")])), "/out": "KEEP" });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ limits: { [name]: limit } }), {
      args: ["-y", ...fixture.args], cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
    } as never, volume);
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes(name), stderr);
    assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
  });
}

it("admits colormap solve, retained float frames, and preview scratch before allocation", async () => {
  const input = frame(8, 8);
  const budget = new MediaBudgetTracker();
  await colormap([input], [source], [target], argument, budget);
  const peak = budget.getStats().peakMemoryBytes;
  for (const maxMemoryBytes of [1, 816, peak - 1]) {
    const limited = new MediaBudgetTracker({ maxMemoryBytes });
    await assert.rejects(colormap([input], [source], [target], argument, limited), { limitName: "maxMemoryBytes" });
    // Failed reservations and successful scratch reservations are both released.
    limited.allocateMemory(maxMemoryBytes);
  }
  const exact = new MediaBudgetTracker({ maxMemoryBytes: peak });
  const [output] = await colormap([input], [source], [target], argument, exact);
  assert.equal(exact.getStats().peakMemoryBytes, peak);
  assert.notEqual(output!.native!.pixels, input.native.pixels);
  assert.equal(output!.native!.rgba, output!.data);
  assert.ok(input.native.pixels.every(value => value === 0));
});

it("checks CPU during colormap pixel evaluation", async () => {
  const budget = new MediaBudgetTracker();
  const reason = new Error("colormap pixel CPU");
  let rendering = false, checks = 0;
  const record = budget.recordFrame.bind(budget);
  budget.recordFrame = (width, height) => { record(width, height); rendering = true; };
  budget.checkCpu = () => { if (rendering && ++checks === 2) throw reason; };
  await assert.rejects(colormap([frame(64, 64)], [source], [target], argument, budget), error => error === reason);
  assert.equal(checks, 2);
});

it("cancels cooperatively inside colormap pixel evaluation", async () => {
  const budget = new MediaBudgetTracker(), controller = new AbortController();
  const reason = new Error("stop colormap");
  let timer: ReturnType<typeof setImmediate> | undefined;
  const record = budget.recordFrame.bind(budget);
  budget.recordFrame = (width, height) => { record(width, height); timer = setImmediate(() => controller.abort(reason)); };
  try {
    await assert.rejects(colormap([frame(64, 64)], [source], [target], argument, budget, controller.signal), error => error === reason);
  } finally { clearImmediate(timer); }
});

it("rejects stale native frames and incomplete charts", async () => {
  const input = frame(8, 8);
  input.native.rgba = new Uint8Array(input.data.length);
  await assert.rejects(colormap([input], [source], [target], argument, new MediaBudgetTracker()), /retained planar float RGB/);
  await assert.rejects(colormap([frame(8, 8)], [source], [frame(3, 1)], argument, new MediaBudgetTracker()), /too few patches/);
  await assert.rejects(colormap([frame(8, 8)], [frame(3, 1)], [target], argument, new MediaBudgetTracker()), /at least four patches/);
});

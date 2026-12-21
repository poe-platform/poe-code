import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { MediaBudgetTracker, scaleVideoPicture } from "@poe-code/mp4-ast";
import { createIl } from "./il.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 YUVA output: only full-resolution alpha rows move.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/il-alpha.json.gz", import.meta.url))).toString("utf8")) as {
  name: string; args: string[]; input: string; output: string;
}[];
for (const fixture of cases) {
  it(`matches recorded il ${fixture.name}`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.input, "hex") });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg",
      args: fixture.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), fixture.output);
  });
}

for (const [format, pixelFormat] of [[33, "yuva420p"], [79, "yuva444p"]] as const) {
  it(`preserves ${pixelFormat} YUV, transparent samples and timing with bounded alpha output`, async () => {
    const width = 2, height = 8;
    const data = new Uint8Array(width * height * 4);
    const pixels = Uint8Array.from({ length: format === 33 ? 40 : 64 }, (_, i) => i * 3);
    const offset = pixels.length - width * height;
    pixels[offset] = 0;
    const frame = { width, height, data, ptsSeconds: 1.75, durationSeconds: 0.25, keyframe: false,
      native: { width, height, rgba: data, pixels, format, colorspace: 5, fullRange: 0 } };
    const before = structuredClone(frame);
    const bytes = pixels.byteLength + data.byteLength;
    const output = await createIl("a=d:as=1", pixelFormat, new MediaBudgetTracker({ maxMemoryBytes: bytes }))(frame);
    const expected = pixels.slice();
    expected.set(Uint8Array.from([2, 3, 6, 7, 10, 11, 14, 15, 0, 1, 4, 5, 8, 9, 12, 13], i => pixels[offset + i]!), offset);
    assert.deepEqual(output.native!.pixels, expected);
    assert.deepEqual(output.data, scaleVideoPicture(output, width, height));
    assert.equal(output.native!.rgba, output.data);
    assert.equal(output.ptsSeconds, frame.ptsSeconds);
    assert.equal(output.durationSeconds, frame.durationSeconds);
    assert.equal(output.keyframe, frame.keyframe);
    assert.deepEqual(frame, before);
    await assert.rejects(createIl("as=1", pixelFormat, new MediaBudgetTracker({ maxMemoryBytes: bytes - 1 }))(frame), /maxMemoryBytes/);
    const { native: ignoredNative, ...preview } = frame;
    await assert.rejects(createIl("as=1", pixelFormat, new MediaBudgetTracker())(preview), /retained/);
    assert.equal(await createIl("a=none:as=0", pixelFormat, new MediaBudgetTracker({ maxMemoryBytes: 1 }))(frame), frame);
  });
}

it("checks CPU and cancellation during full-resolution alpha rows without changing the input", async () => {
  const width = 8192, height = 4;
  const data = new Uint8Array(width * height * 4);
  const pixels = new Uint8Array(data.length);
  const frame = { width, height, data, ptsSeconds: 0, durationSeconds: 1, keyframe: true,
    native: { width, height, rgba: data, pixels, format: 79, colorspace: 5, fullRange: 0 } };
  const before = structuredClone(frame);
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 27) throw new Error("CPU limit"); };
  await assert.rejects(createIl("a=d:as=1", "yuva444p", budget)(frame), /CPU limit/);
  const controller = new AbortController();
  const reason = new Error("stop alpha rows");
  checks = 0;
  budget.checkCpu = () => { if (++checks === 27) controller.abort(reason); };
  await assert.rejects(createIl("as=1", "yuva444p", budget, controller.signal)(frame), error => error === reason);
  assert.deepEqual(frame, before);
  for (const argument of ["as=2", "as=-1", "alpha_swap=invalid", "a=3", "alpha_mode=-1"]) {
    assert.throws(() => createIl(argument, "yuva444p", new MediaBudgetTracker()), /il:/);
  }
});

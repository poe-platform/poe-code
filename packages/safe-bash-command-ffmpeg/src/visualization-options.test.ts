import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { decodeImage, encodeImage } from "@poe-code/image-ast/portable";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createVectorscope } from "./vectorscope.js";
import { createWaveform } from "./waveform.js";
import { visualizationOptions } from "./visualization-options.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./visualization-options-cases.json" with { type: "json" };

for (const { filter, width, height, outputWidth, outputHeight, hashes } of reference.cases) {
  it(`matches recorded RGB visualization: ${filter}`, async () => {
    const volume = Volume.fromJSON({});
    for (let t = 0; t < 2; t++) {
      const data = new Uint8Array(width * height * 4);
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        data.set([(7*x+3*y+87*t)%256, (2*x+9*y+53*t)%256, (4*x+11*y+23*t)%256, 255], (y*width+x)*4);
      }
      volume.writeFileSync(`/f${t}.png`, encodeImage({ width, height, channels: 4, data,
        format: "png", space: "srgb", depth: "uchar", density: 72, hasAlpha: false }, { format: "png" }).data);
    }
    const errors: Uint8Array[] = [];
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-y", "-framerate", "5", "-i", "/f%d.png", "-vf", filter, "/o%d.png"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
    for (let t = 0; t < 2; t++) {
      const frame = decodeImage(volume.readFileSync(`/o${t+1}.png`) as Buffer);
      assert.equal(frame.width, outputWidth);
      assert.equal(frame.height, outputHeight);
      assert.equal(createHash("md5").update(frame.data.filter((_, i) => i % 4 !== 3)).digest("hex"), hashes[t]);
    }
    assert.equal(volume.existsSync("/o3.png"), false);
  });
}

for (const filter of [
  "pixscope=w=0", "pixscope=x=1.01", "pixscope=wx=-1.1", "pixscope=w=2.5",
  "oscilloscope=c=16", "oscilloscope=g=perhaps", "oscilloscope=tw=0",
  "vectorscope=x=3", "vectorscope=l=0.8:h=0.2", "vectorscope=m=unknown",
  "waveform=c=0", "waveform=c=8", "waveform=d=unknown", "waveform=f=flat", "waveform=i=NaN",
  "ciescope=system=unknown", "ciescope=cie=3", "ciescope=fill=maybe", "ciescope=gamma=0", "ciescope=i=2"
]) it(`rejects invalid visualization options before changing output: ${filter}`, async () => {
  const volume = Volume.fromJSON({ "/out.png": "keep" });
  const errors: Uint8Array[] = [];
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-y", "-f", "lavfi", "-i", "color=red:s=2x2:d=0.04", "-vf", filter, "/out.png"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
  } as never, volume);
  assert.equal(result.exitCode, 1);
  assert.ok(Buffer.concat(errors).toString().includes(filter.split("=")[0]!));
  assert.deepEqual(volume.toJSON(), { "/out.png": "keep" });
});

for (const [filter, dimensions, aspect] of [
  ["waveform=m=column:c=7:d=parade:fm=size", "96x256", "32/1"],
  ["waveform=m=row:c=7:d=stack:fm=size", "768x24", "1/24"],
  ["waveform=c=7:fm=none", "32x768", "1/1"]
]) it(`reports waveform dimensions and sample aspect ratio: ${filter}`, async () => {
  const volume = Volume.fromJSON({});
  const errors: Uint8Array[] = [];
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "info", "-f", "lavfi", "-i", "color=red:s=32x24:d=0.04", "-vf", `${filter},showinfo`, "/out.png"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
  } as never, volume);
  const stderr = Buffer.concat(errors).toString();
  assert.equal(result.exitCode, 0, stderr);
  assert.ok(stderr.includes(`s:${dimensions}`), stderr);
  assert.ok(stderr.includes(`sar:${aspect}`), stderr);
});

for (const filter of ["waveform=c=7:d=stack", "vectorscope=e=peak", "ciescope=s=256:i=1"]) {
  it(`enforces output allocation limits before writing: ${filter}`, async () => {
    const volume = Volume.fromJSON({ "/out.png": "keep" });
    const errors: Uint8Array[] = [];
    const result = await executeWithVolume(createFfmpegCommand({ limits: { maxMemoryBytes: 30000 } }), {
      args: ["-y", "-f", "lavfi", "-i", "color=red:s=32x24:d=0.04", "-vf", filter, "/out.png"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 1);
    assert.ok(Buffer.concat(errors).toString().includes("maxMemoryBytes"));
    assert.deepEqual(volume.toJSON(), { "/out.png": "keep" });
  });
}

for (const name of ["vectorscope", "waveform"]) it(`${name} preserves frame timing and input pixels, bounds envelopes, and honors cancellation`, async () => {
  const input = { width: 2, height: 2, data: new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255]),
    ptsSeconds: 0.2, durationSeconds: 0.2, keyframe: true };
  const original = input.data.slice();
  const create = (budget: MediaBudgetTracker, signal?: AbortSignal) => name === "vectorscope"
    ? createVectorscope("e=peak", budget, signal)
    : createWaveform(visualizationOptions(name, "e=peak:c=7:d=parade"), budget, signal);
  const output = await create(new MediaBudgetTracker())(input);
  assert.equal(output.ptsSeconds, input.ptsSeconds);
  assert.equal(output.durationSeconds, input.durationSeconds);
  assert.deepEqual(input.data, original);
  await assert.rejects(create(new MediaBudgetTracker({ maxPixelsPerFrame: 1024 }))(input), /maxPixelsPerFrame/);
  await assert.rejects(create(new MediaBudgetTracker({ maxMemoryBytes: output.data.byteLength }))(input), /maxMemoryBytes/);
  const controller = new AbortController();
  const rendering = create(new MediaBudgetTracker(), controller.signal)(input);
  const reason = new Error("stop scope");
  controller.abort(reason);
  await assert.rejects(rendering, error => error === reason);
});

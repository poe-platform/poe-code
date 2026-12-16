import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { decodeImage } from "@poe-code/image-ast/portable";
import { createFfmpegCommand } from "./index.js";

const inputs = ["-f", "lavfi", "-i", "color=c=red:s=16x16:r=4:d=2",
  "-f", "lavfi", "-i", "color=c=blue:s=16x16:r=4:d=2"];

for (const transition of ["", "transition=fade:", "transition=wipeleft:", "wipeleft:", "transition=unsupported:", "transition=slideright:", "transition=custom:expr=A*P+B*(1-P):", "custom:1:1:A*P+B*(1-P):", "fade:1:1:unused:"]) {
  it(`xfade ${transition || "default fade"} preserves the requested effect`, async () => {
    const volume = Volume.fromJSON({ "/out_1.png": "existing output" });
    const filter = `[0:v][1:v]xfade=${transition}duration=1:offset=1`;
    const errors: Uint8Array[] = [];
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-y", ...inputs, "-filter_complex", filter, "/out_%d.png"],
      cwd: "/", env: {}, signal: new AbortController().signal,

      stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
    } as never, volume);
    if (transition.includes("unsupported")) {
      assert.equal(result.exitCode, 1);
      assert.ok(Buffer.concat(errors).toString().includes("Unsupported xfade transition"));
      assert.equal(volume.readFileSync("/out_1.png", "utf8"), "existing output");
      assert.equal(volume.existsSync("/out_2.png"), false);
      return;
    }
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
    assert.equal(volume.readdirSync("/").length, 12);
    const frames = Array.from({ length: 12 }, (_, i) => decodeImage(volume.readFileSync(`/out_${i + 1}.png`) as Buffer));
    // FFmpeg n9.0.2-39-g7adfbe40dc agrees within 2 levels (native YUV vs portable RGB blending).
    for (let i = 0; i < frames.length; i++) {
      const progress = Math.max(0, Math.min(1, (i - 4) / 4));
      for (let y = 0; y < 16; y++) {
        for (let x = 0; x < 16; x++) {
          const alpha = transition.includes("wipeleft") ? (i >= 8 || x > 16 * (1 - progress) ? 1 : 0) : transition.includes("slideright") ? (i >= 8 || x < Math.floor(16 * progress) ? 1 : 0) : progress;
          assert.deepEqual(Array.from(frames[i]!.data.slice((y * 16 + x) * 4, (y * 16 + x + 1) * 4)),
            [(transition.includes("custom") ? Math.trunc : Math.round)(253 * (1 - alpha)), 0, (transition.includes("custom") ? Math.trunc : Math.round)(254 * alpha), 255], `frame ${i + 1}, pixel ${x},${y}`);
        }
      }
    }
  });
}

for (const [size, rate, error] of [
  ["8x16", 4, "size"],
  ["16x8", 4, "size"],
  ["8x8", 4, "size"],
  ["16x16", 2, "timebase"]
] as const) {
  for (const existing of [false, true]) {
    it(`xfade rejects ${size} at ${rate} fps with ${existing ? "existing" : "new"} output`, async () => {
      const volume = Volume.fromJSON(existing ? { "/out_1.png": "existing output" } : {});
      const before = volume.toJSON();
      const errors: Uint8Array[] = [];
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-y", "-v", "error", ...inputs.slice(0, 4),
          "-f", "lavfi", "-i", `color=c=blue:s=${size}:r=${rate}:d=2`,
          "-filter_complex", "[0:v][1:v]xfade=transition=fade:duration=1:offset=1", "/out_%d.png"],
        cwd: "/", env: {}, signal: new AbortController().signal,

        stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
      } as never, volume);
      assert.notEqual(result.exitCode, 0);
      const stderr = Buffer.concat(errors).toString();
      assert.ok(stderr.includes("xfade") && stderr.includes(error), stderr);
      assert.deepEqual(volume.toJSON(), before);
    });
  }
}

for (const [offset, expected] of [
  ["", [254, 190, 127, 63, 0, 0, 0, 0]],
  [":offset=0", [254, 190, 127, 63, 0, 0, 0, 0]],
  [":offset=1", [254, 254, 254, 254, 254, 190, 127, 63, 0, 0, 0, 0]],
  [":offset=1.5", [254, 254, 254, 254, 254, 254, 254, 190, 0, 0, 0, 0, 0, 0]],
  [":offset=3", [254, 254, 254, 254, 254, 254, 254, 254, 0, 0]]
] as const) {
  it(`xfade duration=1${offset} preserves native transition timing`, async () => {
    const volume = Volume.fromJSON({});
    const errors: Uint8Array[] = [];
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-y", "-v", "error",
        "-f", "lavfi", "-i", "color=c=red:s=8x8:r=4:d=2",
        "-f", "lavfi", "-i", "color=c=blue:s=8x8:r=4:d=2",
        "-filter_complex", `[0:v][1:v]xfade=duration=1${offset}`, "/%d.png"],
      cwd: "/", env: {}, signal: new AbortController().signal,

      stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
    assert.equal(volume.readdirSync("/").length, expected.length);
    // Native FFmpeg PNG red channels; allow one unit for lavfi color conversion.
    for (const [index, red] of expected.entries()) {
      const frame = decodeImage(volume.readFileSync(`/${index + 1}.png`) as Buffer);
      assert.ok(Math.abs(frame.data[0]! - red) <= 1,
        `frame ${index + 1}: expected red ${red}, got ${frame.data[0]}`);
    }
  });
}

for (const [transition, middle] of [
  ["slideright", [130, 140, 10, 20, 170, 180, 50, 60]],
  ["6", [130, 140, 10, 20, 170, 180, 50, 60]],
  ["custom:expr='if(lt(X,W/2),a0(W-1-X,Y),b0(X,Y))'", [40, 30, 130, 140, 80, 70, 170, 180]],
  ["custom:expr='st(0,A);ld(0)*P+B*(1-P)'", [60, 70, 80, 90, 100, 110, 120, 130]],
  ["distance", [60, 70, 80, 90, 100, 110, 120, 130]]
] as const) {
  for (const pipe of [false, true]) {
    it(`renders raw grayscale ${transition} from ${pipe ? "13-byte stdin chunks" : "files"}`, async () => {
      const first = Buffer.from(Array.from({ length: 64 }, (_, i) => (i % 8 + 1) * 10));
      const second = Buffer.from(first.map(value => value + 100));
      const volume = Volume.fromJSON({ "/a.raw": first, "/b.raw": second });
      const before = volume.toJSON();
      const chunks: Uint8Array[] = [];
      let stderr = "";
      const options = ["-f", "rawvideo", "-pixel_format", "gray", "-video_size", "4x2", "-framerate", "4"];
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", ...options, "-i", pipe ? "pipe:0" : "/a.raw", ...options, "-i", "/b.raw",
          "-filter_complex", `[0:v][1:v]xfade=transition=${transition}:duration=1:offset=1`,
          "-pix_fmt", "gray", "-f", "rawvideo", "pipe:1"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () { if (pipe) for (let i = 0; i < first.length; i += 13) yield first.subarray(i, i + 13); })(),
        stdout: { async write(bytes: Uint8Array) { chunks.push(bytes.slice()); } },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const bytes = Buffer.concat(chunks);
      assert.equal(bytes.length, 12 * 8);
      assert.deepEqual([...bytes.subarray(6 * 8, 7 * 8)], middle);
      assert.deepEqual(volume.toJSON(), before);
    });
  }
}

for (const spec of ["custom", "custom:expr=no_such_variable", "custom:expr='a0(1)'", "58"]) {
  it(`rejects invalid xfade ${spec} before changing the output`, async () => {
    const volume = Volume.fromJSON({ "/out_1.png": "existing output" });
    const before = volume.toJSON();
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-y", ...inputs, "-filter_complex", `[0:v][1:v]xfade=transition=${spec}:duration=1:offset=1`, "/out_%d.png"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes("xfade"), stderr);
    assert.deepEqual(volume.toJSON(), before);
  });
}

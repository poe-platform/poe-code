import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: speed=0 repeats this RGBA frame four times.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-gradients-palette.json.gz", import.meta.url))).toString()) as {
  size: string; args: string[]; frameHex: string;
}[];

for (const { size, args, frameHex } of cases) {
  test(`bundled gradients interpolates the enabled palette at ${size}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const frame = Buffer.from(frameHex, "hex");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.deepEqual(output, Buffer.concat([frame, frame, frame, frame]));
    assert.deepEqual([...frame.subarray(-4)], size === "8x6" ? [0, 0, 0, 255] : [0, 128, 0, 255]);
    assert.ok(checks > 1, "generation must keep consulting the caller budget");
    assert.ok(peak >= output.length, "frame storage must be admitted");
    assert.equal(reserved, 0);
  });
}

// Recorded FFmpeg 7.0.2 RGBA output with every palette color fixed and all
// coordinates omitted. Only the seed changes within each size's pair.
for (const [size, seed, bytes, sha256] of [
  ["8x6", 123, 768, "5b1f85e2336f59916607924ee6dd9ea724b82265f9fd35c9f89582e3c484d3c9"],
  ["8x6", 42, 768, "1240b88c6c8fa7f10c9169682f0f1bfb10c018503f02f89326f36839e909484a"],
  ["16x12", 123, 3072, "17192edfb6f61ee58eae40359e19111341968be24133620d8df0f53c68ade71e"],
  ["16x12", 42, 3072, "89bbe2e65b20cf9f7cca97a9ae47d8b0bdf71a144a11f1a84082554074d98bfe"],
  ["24x18", 123, 6912, "7f5fee42c5ed18ffe21d1d0d37f9e24b0767d31a145438a0e2cda5a1a3127b7d"],
  ["24x18", 42, 6912, "4c1a61605950290fa0c3e47cd68ac7897a4f5d4d15202febebc526b4065f3575"]
] as const) {
  test(`bundled gradients initializes omitted coordinates from seed ${seed} at ${size}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i",
        `gradients=size=${size}:rate=4:duration=1:speed=0:nb_colors=8:type=linear:c0=red:c1=yellow:c2=blue:c3=green:c4=white:c5=cyan:c6=purple:c7=black:seed=${seed}`,
        "-frames:v", "8", "-fps_mode", "passthrough", "-pix_fmt", "rgba", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = await readFuseFile(fs, "/out");
    assert.equal(output.length, bytes);
    assert.equal(createHash("sha256").update(output).digest("hex"), sha256);
  });
}

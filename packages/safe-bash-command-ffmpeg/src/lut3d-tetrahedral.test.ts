import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { lut3d } from "./lut3d.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2: red-fastest 2x2x2 RGB cube, endpoints, and varying alpha.
const recordings = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/lut3d-tetrahedral.json.gz", import.meta.url))).toString()) as
  { case: { name: string; args: string[]; files: Record<string, string> }; expectedHex: string }[];

const first = recordings[0]!;
recordings.push({ ...first, case: { ...first.case, name: "default interpolation",
  args: first.case.args.map(argument => argument.startsWith("lut3d=") ? "lut3d=/map.cube" : argument) } });

for (const { case: fixture, expectedHex } of recordings) {
  it(`matches recorded lut3d tetrahedral pixels: ${fixture.name}`, async () => {
    const files = Object.fromEntries(Object.entries(fixture.files).map(([name, hex]) => [name, Buffer.from(hex, "hex")]));
    const volume = Volume.fromJSON(files);
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: fixture.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), expectedHex);
    for (const [name, bytes] of Object.entries(files)) assert.deepEqual(volume.readFileSync(name), bytes);
  });
}

it("clips and truncates tetrahedral RGB and preserves alpha and frame timing", async () => {
  const cube = new TextEncoder().encode("LUT_3D_SIZE 2\n" + "-1 0.5 2\n".repeat(8));
  const data = new Uint8Array([0, 0, 0, 19, 127, 127, 127, 31, 255, 255, 255, 41]);
  const input = { width: 3, height: 1, data, ptsSeconds: 2, durationSeconds: 0.5, keyframe: true };
  const [output] = await lut3d([input], "/map.cube", new MediaBudgetTracker(), async () => cube);
  assert.deepEqual(output, { ...input, data: new Uint8Array([0, 127, 255, 19, 0, 127, 255, 31, 0, 127, 255, 41]) });
});

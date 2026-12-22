import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: fixed palette, one pixel changed at (2, 1), then restored.
const recordings = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-paletteuse-diffusion.json.gz", import.meta.url))).toString()) as {
  name: string; args: string[]; files: Record<string, string>; expectedHex: string;
}[];

for (const recording of recordings) test(`bundled Floyd-Steinberg diffusion matches ${recording.name}`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  for (const [path, hex] of Object.entries(recording.files)) await writeFuseFile(fs, path, Buffer.from(hex, "hex"));
  let stderr = "", reserved = 0, peak = 0, checks = 0;
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: recording.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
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
  const output = Buffer.from(await readFuseFile(fs, "/out"));
  assert.deepEqual(output, Buffer.from(recording.expectedHex, "hex"));
  for (const [path, hex] of Object.entries(recording.files)) {
    assert.equal(Buffer.from(await readFuseFile(fs, path)).toString("hex"), hex);
  }
  assert.ok(checks > 1);
  assert.ok(peak > 0);
  assert.equal(reserved, 0);

  const width = Number(recording.name.split("/")[0]), frameBytes = width * width * 4;
  const first = output.subarray(0, frameBytes), changed = output.subarray(frameBytes, frameBytes * 2);
  assert.deepEqual(output.subarray(frameBytes * 2), first);
  const changedPixel = (width + 2) * 4;
  assert.notDeepEqual(changed.subarray(changedPixel, changedPixel + 4), first.subarray(changedPixel, changedPixel + 4));
  const outside = Buffer.concat([changed.subarray(0, changedPixel), changed.subarray(changedPixel + 4)]);
  const priorOutside = Buffer.concat([first.subarray(0, changedPixel), first.subarray(changedPixel + 4)]);
  if (recording.name.endsWith("/active")) assert.deepEqual(outside, priorOutside);
  else assert.notDeepEqual(outside, priorOutside);
});

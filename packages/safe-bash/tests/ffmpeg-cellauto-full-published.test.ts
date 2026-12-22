import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 RGB24 frames for the same seed with both initial fill modes.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-cellauto-full.json.gz", import.meta.url))).toString()) as {
  size: string; full: number; args: string[]; nativeHex: string;
}[];

for (const size of new Set(cases.map(entry => entry.size))) {
  test(`bundled cellauto fills the first frame only with full=1 at ${size}`, async t => {
    const outputs = new Map<number, Buffer>();
    for (const { args, full, nativeHex } of cases.filter(entry => entry.size === size)) {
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
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.deepEqual(output, Buffer.from(nativeHex, "hex"));
      assert.ok(checks > 1, "generation must consult the caller budget");
      assert.ok(peak >= output.length, "live frames must be admitted");
      assert.equal(reserved, 0);
      outputs.set(full, output);
    }
    const [width, height] = size.split("x").map(Number);
    const rowBytes = width! * 3, frameBytes = rowBytes * height!;
    const empty = outputs.get(0)!, full = outputs.get(1)!;
    assert.equal(empty.length, frameBytes * 4);
    assert.equal(full.length, frameBytes * 4);
    assert.deepEqual(empty.subarray(0, rowBytes), full.subarray(0, rowBytes));
    assert.ok(empty.subarray(rowBytes, frameBytes).every(byte => byte === 0));
    assert.ok(full.subarray(rowBytes, frameBytes).some(byte => byte !== 0));
    for (let frame = 1; frame < 4; frame++) {
      assert.deepEqual(
        full.subarray(frame * frameBytes, (frame + 1) * frameBytes - rowBytes),
        full.subarray((frame - 1) * frameBytes + rowBytes, frame * frameBytes),
        "each subsequent full frame advances one row"
      );
      assert.ok(empty.subarray(frame * frameBytes + (frame + 1) * rowBytes, (frame + 1) * frameBytes)
        .every(byte => byte === 0), "full=0 adds only one generation per frame");
    }
  });
}

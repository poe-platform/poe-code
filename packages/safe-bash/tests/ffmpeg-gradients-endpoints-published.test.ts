import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 RGBA recordings: shift each endpoint coordinate inward by two
// pixels independently. At speed=0, all four recorded frames are identical.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-gradients-endpoints.json.gz", import.meta.url))).toString()) as {
  size: string; option: string; args: string[]; frameHex: string;
}[];

for (const size of new Set(cases.map(entry => entry.size))) {
  test(`bundled gradients projects along each configured endpoint at ${size}`, async t => {
    let baseline: Buffer | undefined;
    for (const { option, args, frameHex } of cases.filter(entry => entry.size === size)) {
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
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      const frame = Buffer.from(frameHex, "hex");
      assert.deepEqual(output, Buffer.concat([frame, frame, frame, frame]), option);
      if (option === "baseline") baseline = output;
      else assert.notDeepEqual(output, baseline, `${option} must change the projection`);
      assert.ok(checks > 1, "generation must keep consulting the caller budget");
      assert.ok(peak >= output.length, "frame memory must be admitted");
      assert.equal(reserved, 0);
    }
  });
}

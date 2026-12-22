import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: two RGBA frames at 16x16 and 24x24.
// Brightness adds brightness*spill to all three corrected normalized channels.
const cases = JSON.parse(gunzipSync(readFileSync(new URL(
  "./fixtures/ffmpeg-despill-brightness.json.gz", import.meta.url
))).toString()) as { name: string; args: string[]; inputHex: string; expectedHex: string }[];

for (const fixture of cases) {
  const bright = fixture.args.includes("despill=brightness=0.5");
  for (const control of bright ? [false] : [true, false]) {
    test(`bundled despill ${control ? "null control" : "brightness"}: ${fixture.name}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = Buffer.from(fixture.inputHex, "hex");
      await writeFuseFile(fs, "/in", input);
      const args = [...fixture.args];
      if (control) args[args.indexOf("-vf") + 1] = "null";
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args, fs, cwd: "/", env: {},
        signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
        stdout: { async write() {} },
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
      assert.deepEqual(output, control ? input : Buffer.from(fixture.expectedHex, "hex"));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      for (let offset = 3; offset < input.length; offset += 4) {
        assert.equal(output[offset], input[offset], "alpha remains unchanged");
      }
      if (!control && args.includes("16x16")) {
        assert.deepEqual([...output.subarray(4, 8)], bright ? [242, 176, 109, 115] : [188, 121, 55, 115]);
      }
      assert.ok(peak >= 512 * 1024 * 1024, "reserves the bounded worker heap, including frames and scratch storage");
      assert.ok(checks > 1, "checks the execution budget while processing");
      assert.equal(reserved, 0, "releases runtime memory");
    });
  }
}

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// Recorded FFmpeg 7.0.2 RGB24 pixels and framecrc packets, independently checked
// against the grid/history model. Never display these synthetic flash inputs.
// The low threshold duplicates two frames before blending; t=0.1 has identical
// output. Threshold 20 accepts all but one frame, and every case accepts frame 0.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/photosensitivity-threshold.json.gz", import.meta.url))).toString()) as {
  inputHex: string;
  cases: { operation: string; args: string[]; outputHex: string; packets: number[][]; timebase: string }[];
};

for (const { operation, args, outputHex, packets, timebase } of fixture.cases) {
  for (const format of ["rawvideo", "framecrc"]) {
    test(`photosensitivity ${operation} preserves recorded ${format} pixels and timing`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = Buffer.from(fixture.inputHex, "hex");
      await writeFuseFile(fs, "/in", input);
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: [...args.slice(0, -2), format, "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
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
      assert.equal(reserved, 0);
      assert.ok(peak >= 512 * 1024 * 1024);
      assert.ok(checks > 1);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      if (format === "rawvideo") {
        assert.deepEqual(output, Buffer.from(outputHex, "hex"));
        assert.equal(output.length, 16 * 32 * 24 * 3);
        assert.deepEqual(output.subarray(0, 32 * 24 * 3), input.subarray(0, 32 * 24 * 3));
      } else {
        const lines = output.toString().trim().split("\n");
        assert.ok(lines.includes(`#tb 0: ${timebase}`));
        assert.deepEqual(lines.filter(line => !line.startsWith("#"))
          .map(line => line.split(",").map(Number)), packets);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    });
  }
}

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// Recorded FFmpeg 7.0.2 RGB24 pixels, framecrc packets and badness history,
// independently checked against the grid/history model. Never display these
// synthetic flash inputs. Bypass preserves pixels while still updating history;
// its badness exceeds even threshold=20, so raising the threshold is insufficient.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/photosensitivity-bypass.json.gz", import.meta.url))).toString()) as {
  inputHex: string;
  cases: { operation: string; args: string[]; outputHex: string; packets: number[][]; timebase: string; badness: string[] }[];
};

for (const { operation, args, outputHex, packets, timebase, badness } of fixture.cases) {
  for (const format of ["rawvideo", "framecrc"]) {
    test(`photosensitivity ${operation} preserves recorded ${format} pixels, timing and history`, async t => {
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
      assert.deepEqual(stderr.split("\n").filter(line => line.includes("] badness:"))
        .map(line => line.slice(line.indexOf("] ") + 2)), badness);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      if (format === "rawvideo") {
        assert.deepEqual(output, Buffer.from(outputHex, "hex"));
        assert.equal(output.length, 16 * 32 * 24 * 3);
        if (operation === "bypass") assert.deepEqual(output, input);
        else assert.notDeepEqual(output, input);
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

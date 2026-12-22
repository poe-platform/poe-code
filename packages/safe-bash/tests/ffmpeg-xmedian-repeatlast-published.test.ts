import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-xmedian-repeatlast.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: four main frames at 8 fps, four secondary frames at 2 fps.
for (const fixture of fixtures) for (const repeatlast of [0, 1] as const) {
  test(`bundled xmedian preserves the ${fixture.size}x${fixture.size} timeline with repeatlast=${repeatlast}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    for (const [path, bytes] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, path, inflateSync(Buffer.from(bytes, "base64")));
    }
    const timestamps = repeatlast ? [0, 1, 2, 3, 4, 8, 12] : [0, 1, 2, 3];
    for (const format of ["rawvideo", "framecrc"]) {
      const args = [...fixture.args];
      args[args.indexOf("-filter_complex") + 1] = `[0:v][1:v][2:v]xmedian=inputs=3:planes=15:percentile=0.5:repeatlast=${repeatlast}[out]`;
      args[args.length - 2] = format;
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-y", ...args], fs, cwd: "/", env: {},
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
      const frameBytes = fixture.size * fixture.size * 3;
      if (format === "rawvideo") {
        assert.equal(output.length, timestamps.length * frameBytes);
        assert.deepEqual(output, inflateSync(Buffer.from(fixture.expected[repeatlast], "base64")));
      } else {
        const lines = output.toString().trim().split("\n");
        assert.ok(lines.includes("#tb 0: 1/8"), output.toString());
        assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line =>
          line.split(",").slice(0, 5).map(value => Number(value.trim()))),
        timestamps.map(pts => [0, pts, pts, 1, frameBytes]));
      }
      assert.ok(checks > 1);
      assert.ok(peak > 0);
      assert.equal(reserved, 0);
    }
    for (const [path, bytes] of Object.entries(fixture.files)) {
      assert.deepEqual(Buffer.from(await readFuseFile(fs, path)), inflateSync(Buffer.from(bytes, "base64")));
    }
  });
}

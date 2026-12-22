import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-hsvhold-soft.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: independent saturation, value and blend pairs,
// each with three YUVA444P frames. Store shared inputs once per resolution.
for (const fixture of fixtures) {
  test(`bundled hsvhold matches fractional chroma selection at ${fixture.size}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(fixture.input, "base64"));
    const [width, height] = fixture.size.split("x").map(Number);
    const planeSize = width! * height!;
    assert.equal(input.length, planeSize * 4 * 3);
    await writeFuseFile(fs, "/in", input);
    for (const row of [{ filter: "null", output: fixture.input }, ...fixture.cases]) {
      const args = [...fixture.args, "-y"];
      args[args.indexOf("-vf") + 1] = row.filter;
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args, fs, cwd: "/", env: {},
        signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.deepEqual(output, inflateSync(Buffer.from(row.output, "base64")), row.filter);
      for (let frame = 0; frame < 3; frame++) {
        for (const plane of [0, 3]) {
          const start = (frame * 4 + plane) * planeSize;
          assert.deepEqual(output.subarray(start, start + planeSize), input.subarray(start, start + planeSize));
        }
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    }
  });
}

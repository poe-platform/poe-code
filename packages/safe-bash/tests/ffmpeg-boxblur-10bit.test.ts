import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import recordings from "./fixtures/ffmpeg-boxblur-10bit.json" with { type: "json" };

// Independent @ffmpeg/core 0.12.10 recordings: 16x12 frames at 4 fps,
// with little-endian 10-bit samples in 16-bit YUV420P/YUV444P planes.
async function run(format: string, input: Buffer, filter: string, outputFormat = "rawvideo") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
        "-video_size", "16x12", "-framerate", "4", "-i", "/in", "-vf", filter,
        "-vsync", "0", "-pix_fmt", format, "-f", outputFormat, "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    return Buffer.from(await readFuseFile(fs, "/out"));
  } finally { await fs.destroy(); }
}

for (const { format, inputHex, cases } of recordings) {
  const input = Buffer.from(inputHex, "hex");
  for (const { filter, expectedHex } of cases) {
    test(`bundled ${format} ${filter} matches every recorded plane sample`, async () => {
      const output = await run(format, input, filter);
      assert.deepEqual(output, Buffer.from(expectedHex, "hex"));
      if (filter === "boxblur=1:2:0:0") {
        assert.deepEqual(output.subarray(384), input.subarray(384));
        assert.notDeepEqual(output.subarray(0, 384), input.subarray(0, 384));
      }
    });
  }

  test(`bundled ${format} bypass preserves both bytes of every sample`, async () => {
    for (const filter of ["null", "boxblur=0:2", "boxblur=2:0", "boxblur=1:1:enable=0"]) {
      assert.deepEqual(await run(format, input, filter), input);
    }
  });

  test(`bundled ${format} boxblur preserves timestamps, duration and timeline selection`, async () => {
    const blurred = Buffer.from(cases[0]!.expectedHex, "hex");
    const output = await run(format, Buffer.concat([input, input]),
      "boxblur=1:1:enable='eq(t,0.25)'", "framemd5");
    const lines = output.toString().trim().split("\n");
    assert.ok(lines.includes("#tb 0: 1/4"));
    assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line =>
      line.split(",").map(value => value.trim())), [input, blurred].map((frame, n) =>
      ["0", String(n), String(n), "1", String(input.length), createHash("md5").update(frame).digest("hex")]));
  });
}

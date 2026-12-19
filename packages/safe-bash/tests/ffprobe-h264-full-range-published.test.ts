import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import fixtures from "../../mp4-ast/src/fixtures/h264-full-range.json" with { type: "json" };

for (const [name, hex] of Object.entries(fixtures)) {
  test(`bundled ffprobe reports full-range H.264 from ${name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", Buffer.from(hex, "hex"));
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", args: ["-v", "error", "-show_streams", "-show_entries",
          "stream=codec_name,pix_fmt,color_range,width,height", "-of", "json", "/in"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const streams = JSON.parse(stdout).streams;
      assert.equal(streams.length, 1);
      assert.equal(streams[0].codec_name, "h264");
      assert.equal(streams[0].width, 4);
      assert.equal(streams[0].height, 2);
      assert.equal(streams[0].color_range, "pc");
      assert.equal(streams[0].pix_fmt, "yuvj444p");
    } finally {
      await fs.destroy();
    }
  });
}

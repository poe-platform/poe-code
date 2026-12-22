import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import cases from "./fixtures/ffmpeg-venc-params.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: all-intra MPEG-2, four frames, 16 pixels high.
// Check the decoded frames and side data before testing the block overlay.
for (const fixture of cases) {
  test(`bundled MPEG-2 exports encoding parameters at width ${fixture.width}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let reserved = 0;
    try {
      await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.input, "base64")));
      for (const filter of ["showinfo", "codecview=block=0", "codecview=block=1"]) {
        let stderr = "";
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: ["-y", "-v", "info", "-export_side_data", "+venc_params",
            "-f", "mpegvideo", "-i", "/in", "-vf", filter, "-fps_mode", "passthrough",
            "-pix_fmt", "yuv420p", "-bitexact", "-f", "rawvideo", "/out"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
        });
        assert.equal(result.exitCode, 0, stderr);
        const output = Buffer.from(await readFuseFile(fs, "/out"));
        assert.deepEqual(output, inflateSync(Buffer.from(
          filter === "codecview=block=1" ? fixture.overlay : fixture.decoded, "base64"
        )), filter);
        assert.equal(reserved, 0);
        if (filter === "showinfo") {
          const blocks: number[] = [];
          for (const line of stderr.split("\n")) {
            if (line.includes("Parsed_showinfo") && line.includes(" n:")) blocks.push(0);
            const parameters = line.split("Video encoding parameters: type 2; ")[1];
            if (parameters !== undefined) blocks[blocks.length - 1] = Number(parameters.split(" blocks;")[0]);
          }
          assert.deepEqual(blocks, [fixture.width / 16, fixture.width / 16, fixture.width / 16, 0], stderr);
        }
      }
    } finally { await fs.destroy(); }
  });
}

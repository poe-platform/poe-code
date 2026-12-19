import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-fieldmatch-chroma.json" with { type: "json" };

test("bundled ffmpeg classifies chroma combing without changing the selected fields", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.inputDeflate, "base64")));
    for (const expected of fixture.results) {
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "debug", "-y", "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", "32x24",
          "-framerate", "24", "-i", "/in", "-vf", `fieldmatch${expected.option ? `=${expected.option}` : ""}`,
          "-vsync", "0", "-pix_fmt", "yuv444p", "-f", "rawvideo", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(createHash("sha256").update(await readFuseFile(fs, "/out")).digest("hex"), expected.sha256);
      assert.deepEqual(stderr.split("\n").filter(line => line.includes("SC:")).map(line => line.slice(line.indexOf("SC:"))), expected.logs);
    }
  } finally { await fs.destroy(); }
});

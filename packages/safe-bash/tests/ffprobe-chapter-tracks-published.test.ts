import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

const bytes = readFileSync(new URL("../../mp4-ast/src/fixtures/chapters/video.mp4", import.meta.url));
test("bundled ffprobe identifies referenced MP4 chapter data tracks", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", bytes);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", args: ["-v", "error", "-show_chapters", "-show_streams", "-of", "json", "/in"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { yield bytes; } },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const { streams, chapters } = JSON.parse(stdout);
    assert.equal(streams.length, 2);
    assert.equal(streams[0].codec_type, "video");
    assert.equal(streams[0].codec_name, "h264");
    assert.equal(streams[0].tags.language, "fra");
    assert.equal(streams[1].codec_type, "data");
    assert.equal(streams[1].codec_name, "bin_data");
    assert.equal(streams[1].codec_tag_string, "text");
    assert.deepEqual(chapters.map((chapter: { start_time: string; end_time: string; tags: { title: string } }) =>
      [Number(chapter.start_time), Number(chapter.end_time), chapter.tags.title]), [[0, 0.2, "Opening"], [0.2, 0.5, "Closing"]]);
  } finally {
    await fs.destroy();
  }
});

import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";

// ICO directory: 2x3 red PNG at byte 38, 4x2 translucent green PNG at byte 113.
const ico = Buffer.from(
  "AAABAAIAAgMAAAEAIABLAAAAJgAAAAQCAAABACAASwAAAHEAAACJUE5HDQoaCgAAAA1JSERSAAAAAgAAAAMIBgAAALnq3oEAAAASSURBVHicY/zPwABEDAyMGAwAXPQF/hbRwZoAAAAASUVORK5CYIKJUE5HDQoaCgAAAA1JSERSAAAABAAAAAIIBgAAAH+ofWMAAAASSURBVHicY2T4z9DAgAQY0QUARKYDAbI+nfAAAAAASUVORK5CYII=",
  "base64"
);

for (const mode of ["file", "stdin", "explicit"]) {
  test(`bundled ffprobe retains both PNG ICO packet positions through ${mode}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/input.ico", ico);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe",
      args: ["-v", "error", "-show_packets", "-show_streams", "-of", "json",
        ...(mode === "explicit" ? ["-f", "ico"] : []), mode === "stdin" ? "pipe:0" : "/input.ico"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {
        if (mode === "stdin") for (let offset = 0; offset < ico.length; offset += 17) yield ico.subarray(offset, offset + 17);
      } },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = JSON.parse(stdout);
    assert.deepEqual(output.packets.map(({ stream_index, size, pos }: { stream_index: number; size: string; pos: string }) =>
      ({ stream_index, size, pos })), [
      { stream_index: 0, size: "75", pos: "38" },
      { stream_index: 1, size: "75", pos: "113" }
    ]);
    assert.deepEqual(output.streams.map(({ codec_name, width, height }: { codec_name: string; width: number; height: number }) =>
      ({ codec_name, width, height })), [
      { codec_name: "png", width: 2, height: 3 },
      { codec_name: "png", width: 4, height: 2 }
    ]);
  });
}

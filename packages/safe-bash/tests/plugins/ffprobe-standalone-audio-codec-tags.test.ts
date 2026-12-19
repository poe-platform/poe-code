import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createFfprobeCommand } from "../../src/commands/ffprobe/index.js";

// The maintained audio ffprobe.json records zero tags and frame rates for these formats.
for (const [fixture, format, codec] of [
  ["cbr.mp3", "mp3", "mp3"],
  ["vbr.mp3", "mp3", "mp3"],
  ["tone.flac", "flac", "flac"],
  ["tone.ogg", "ogg", "vorbis"]
] as const) for (const explicit of [false, true]) for (const stdin of [false, true]) {
  test(`bundled ffprobe reports zero ${fixture} tags and frame rates (${explicit ? "explicit" : "automatic"}, ${stdin ? "stdin" : "file"})`, async () => {
    const bytes = await readFile(new URL(`../../../safe-bash-command-ffprobe/src/fixtures/safe-bash-command-audio/${fixture}`, import.meta.url));
    const fs = createMemoryFuseFileSystem();
    let output = "", diagnostic = "";
    try {
      if (!stdin) await writeFuseFile(fs, "/input", bytes);
      const result = await createFfprobeCommand().execute({
        command: "ffprobe",
        args: ["-v", "error", ...(explicit ? ["-f", format] : []), "-show_streams", "-show_format", "-of", "json", stdin ? "pipe:0" : "/input"],
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {
          if (stdin) for (let offset = 0; offset < bytes.length; offset += 97) yield bytes.subarray(offset, offset + 97);
        } },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, diagnostic);
      assert.equal(diagnostic, "");
      const probe = JSON.parse(output);
      assert.equal(probe.streams.length, 1);
      assert.equal(probe.streams[0].codec_name, codec);
      assert.equal(probe.streams[0].r_frame_rate, "0/0");
      assert.equal(probe.streams[0].avg_frame_rate, "0/0");
      assert.equal(probe.streams[0].codec_tag, "0x0000");
      assert.equal(probe.streams[0].codec_tag_string, "[0][0][0][0]");
      assert.equal(probe.format.format_name, format);
    } finally { await fs.destroy(); }
  });
}

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createFfprobeCommand } from "../../src/commands/ffprobe/index.js";

for (const [fixture, format, codec] of [
  ["safe-bash-command-audio/vbr.mp3", "mp3", "mp3"],
  ["safe-bash-command-audio/tone.flac", "flac", "flac"],
  ["safe-bash-command-audio/tone.ogg", "ogg", "vorbis"],
  ["mp4-ast/tone-opus.ogg", "ogg", "opus"]
] as const) for (const stdin of [false, true]) {
  test(`bundled ffprobe reports zero compressed width for explicit ${codec} via ${stdin ? "stdin" : "file"}`, async () => {
    const bytes = await readFile(new URL(`../../../safe-bash-command-ffprobe/src/fixtures/${fixture}`, import.meta.url));
    const fs = createMemoryFuseFileSystem();
    let output = "", diagnostic = "";
    try {
      if (!stdin) await writeFuseFile(fs, "/input", bytes);
      const result = await createFfprobeCommand().execute({
        command: "ffprobe",
        args: ["-v", "error", "-f", format, "-show_streams", "-show_format", "-of", "json", stdin ? "pipe:0" : "/input"],
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {
          if (stdin) for (let offset = 0; offset < bytes.length; offset += 97) yield bytes.subarray(offset, offset + 97);
        } },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, diagnostic);
      const stream = JSON.parse(output).streams[0];
      assert.equal(stream.codec_name, codec);
      assert.equal(stream.bits_per_sample, 0);
      if (codec === "flac") assert.equal(stream.bits_per_raw_sample, "24");
    } finally { await fs.destroy(); }
  });
}

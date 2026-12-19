import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createFfprobeCommand } from "../../src/commands/ffprobe/index.js";

// Recorded FFprobe output for tone.flac is s32; the ID3 baseline fixture is 16-bit.
for (const [fixture, sampleFormat] of [
  ["safe-bash-command-audio/tone.flac", "s32"],
  ["audio-ast/id3-prefix-base.flac", "s16"]
] as const) for (const explicit of [false, true]) for (const stdin of [false, true]) {
  test(`bundled ffprobe preserves FLAC ${sampleFormat} (${explicit ? "explicit" : "automatic"}, ${stdin ? "stdin" : "file"})`, async () => {
    const bytes = await readFile(new URL(`../../../safe-bash-command-ffprobe/src/fixtures/${fixture}`, import.meta.url));
    const fs = createMemoryFuseFileSystem();
    let output = "", diagnostic = "";
    try {
      if (!stdin) await writeFuseFile(fs, "/tone.flac", bytes);
      const result = await createFfprobeCommand().execute({
        command: "ffprobe",
        args: ["-v", "error", ...(explicit ? ["-f", "flac"] : []), "-show_streams", "-show_format", "-of", "json", stdin ? "pipe:0" : "/tone.flac"],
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
      assert.equal(probe.streams[0].codec_name, "flac");
      assert.equal(probe.streams[0].sample_fmt, sampleFormat);
      assert.equal(probe.format.format_name, "flac");
    } finally { await fs.destroy(); }
  });
}

import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createFfprobeCommand } from "../../src/commands/ffprobe/index.js";

// FFmpeg n7.0.2 libavformat/demux.c truncates 22762 * 8 / 0.12 to 1517466.
for (const explicit of [false, true]) for (const stdin of [false, true]) {
  test(`truncates FLAC container bitrate (${explicit ? "explicit" : "automatic"}, ${stdin ? "pipe" : "file"})`, async () => {
    const bytes = readFileSync(new URL("../../../safe-bash-command-ffprobe/src/fixtures/safe-bash-command-audio/tone.flac", import.meta.url));
    const fs = createMemoryFuseFileSystem();
    let output = "", diagnostic = "";
    try {
      if (!stdin) await writeFuseFile(fs, "/in.flac", bytes);
      const args = ["-v", "error", ...(explicit ? ["-f", "flac"] : []), "-show_streams", "-show_format", "-of", "json", stdin ? "pipe:0" : "/in.flac"];
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", args, cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() { if (stdin) yield bytes; } },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, diagnostic);
      assert.equal(diagnostic, "");
      const probe = JSON.parse(output);
      assert.equal(probe.streams.length, 1);
      assert.equal(probe.streams[0].codec_name, "flac");
      assert.equal(probe.streams[0].duration, "0.120000");
      assert.equal(probe.streams[0].duration_ts, 5760);
      assert.equal(probe.streams[0].bit_rate, undefined);
      assert.equal(probe.format.format_name, "flac");
      assert.equal(probe.format.duration, "0.120000");
      if (stdin) {
        assert.equal(probe.format.size, undefined);
        assert.equal(probe.format.bit_rate, undefined);
      } else {
        assert.equal(probe.format.size, "22762");
        assert.equal(probe.format.bit_rate, "1517466");
      }
    } finally { await fs.destroy(); }
  });
}

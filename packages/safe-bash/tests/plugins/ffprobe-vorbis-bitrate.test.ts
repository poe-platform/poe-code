import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createFfprobeCommand } from "../../src/commands/ffprobe/index.js";

// Recorded FFprobe output for tone.ogg: stream 112000 bit/s, container 330600 bit/s.
const input = new URL("../../../safe-bash-command-ffprobe/src/fixtures/safe-bash-command-audio/tone.ogg", import.meta.url);

for (const explicit of [false, true]) for (const stdin of [false, true]) {
  test(`bundled ffprobe preserves Vorbis nominal bitrate (${explicit ? "explicit" : "automatic"}, ${stdin ? "stdin" : "file"})`, async () => {
    const bytes = await readFile(input);
    const fs = createMemoryFuseFileSystem();
    let output = "", diagnostic = "";
    try {
      if (!stdin) await writeFuseFile(fs, "/tone.ogg", bytes);
      const result = await createFfprobeCommand().execute({
        command: "ffprobe",
        args: ["-v", "error", ...(explicit ? ["-f", "ogg"] : []), "-show_streams", "-show_format", "-of", "json", stdin ? "pipe:0" : "/tone.ogg"],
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
      assert.equal(probe.streams[0].codec_name, "vorbis");
      assert.equal(probe.streams[0].bit_rate, "112000");
      assert.equal(probe.format.format_name, "ogg");
      if (!stdin) assert.equal(probe.format.bit_rate, "330600");
    } finally { await fs.destroy(); }
  });
}

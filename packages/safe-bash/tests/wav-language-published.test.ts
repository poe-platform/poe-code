import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { parseAudio, probeWavSource } from "../src/audio-ast.js";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

const bytes = Buffer.from("524946465000000057415645666d74201000000001000100401f0000803e0000020010004c49535420000000494e464f494c4e4704000000656e67005a5a5a5a08000000756e6b6e6f776e006461746104000000002000e0", "hex");
const expected = { language: "eng", ZZZZ: "unknown" };

it("bundles the WAV language conversion in the public audio API", async () => {
  assert.deepEqual(parseAudio(bytes).tags, expected);
  assert.deepEqual((await probeWavSource({ size: bytes.length, async read(offset, length) {
    assert.ok(length <= 16384);
    assert.ok(offset + length <= bytes.length - 4, "must not request PCM payload");
    return bytes.subarray(offset, offset + length);
  } })).tags, expected);
});

// Recorded FFmpeg/FFprobe fields for the current bundled command implementation.
for (const target of ["/a.wav", "-"]) for (const explicit of [false, true]) {
  it(`bundled commands normalize WAV language: ${target}, forced=${explicit}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      if (target !== "-") await writeFuseFile(fs, target, bytes);
      for (const command of [createFfprobeCommand(), createFfmpegCommand()]) {
        let output = "", diagnostic = "";
        const args = ["-v", "error", ...(explicit ? ["-f", "wav"] : []),
          ...(command.name === "ffprobe" ? ["-show_entries", "format_tags", "-of", "json", target]
            : ["-i", target, "-f", "ffmetadata", "-"])];
        const result = await command.execute({ command: command.name, args, cwd: "/", env: {}, fs,
          signal: AbortSignal.timeout(10000),
          stdin: (async function* () {
            if (target === "-") for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
          })(),
          stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
        });
        assert.equal(result.exitCode, 0, diagnostic);
        if (command.name === "ffprobe") assert.deepEqual(JSON.parse(output).format.tags, expected);
        else {
          const [header, ...lines] = output.trim().split("\n");
          assert.equal(header, ";FFMETADATA1");
          const { encoder, ...tags } = Object.fromEntries(lines.map(line => line.split("=")));
          assert.ok(encoder);
          assert.deepEqual(tags, expected);
        }
      }
    } finally { await fs.destroy(); }
  });
}

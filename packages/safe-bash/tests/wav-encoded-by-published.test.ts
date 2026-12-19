import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { parseAudio, probeWavSource } from "../src/audio-ast.js";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded FFprobe format.tags for mono 8 kHz PCM with ITCH and an unknown INFO key.
const bytes = Buffer.from("524946465600000057415645666d74201000000001000100401f0000803e0000020010004c49535426000000494e464f495443480a00000053657373696f6e2041005a5a5a5a08000000756e6b6e6f776e006461746104000000002000e0", "hex");
const expected = { encoded_by: "Session A", ZZZZ: "unknown" };

it("bundles the WAV ITCH conversion in the public audio API", async () => {
  assert.deepEqual(parseAudio(bytes).tags, expected);
  assert.deepEqual((await probeWavSource({ size: bytes.length, async read(offset, length) {
    assert.ok(length <= 16384);
    assert.ok(offset + length <= bytes.length - 4, "must not request PCM payload");
    return bytes.subarray(offset, offset + length);
  } })).tags, expected);
});

for (const target of ["/a.wav", "-"]) for (const explicit of [false, true]) {
  for (const maxInputBytes of [bytes.length, bytes.length - 1]) {
    it(`bundled ffprobe preserves WAV ITCH tags and input limits: ${target}, forced=${explicit}, limit=${maxInputBytes}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        if (target !== "-") await writeFuseFile(fs, target, bytes);
        let output = "", diagnostic = "";
        const result = await createFfprobeCommand({ limits: { maxInputBytes } }).execute({
          command: "ffprobe", cwd: "/", env: {}, fs, signal: AbortSignal.timeout(10000),
          args: ["-v", "error", ...(explicit ? ["-f", "wav"] : []), "-show_entries", "format_tags", "-of", "json", target],
          stdin: (async function* () {
            if (target === "-") for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
          })(),
          stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
        });
        if (maxInputBytes === bytes.length) {
          assert.equal(result.exitCode, 0, diagnostic);
          assert.deepEqual(JSON.parse(output).format.tags, expected);
        } else {
          assert.notEqual(result.exitCode, 0);
          assert.ok(diagnostic.includes("Media input limit exceeded"), diagnostic);
        }
      } finally { await fs.destroy(); }
    });
  }
}

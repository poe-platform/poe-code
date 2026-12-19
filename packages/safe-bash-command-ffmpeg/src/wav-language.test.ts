import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { executeWithVolume } from "./test-filesystem.test.js";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";

// Recorded FFmpeg INFO conversion; preserve unknown keys alongside language.
const bytes = Buffer.from("524946465000000057415645666d74201000000001000100401f0000803e0000020010004c49535420000000494e464f494c4e4704000000656e67005a5a5a5a08000000756e6b6e6f776e006461746104000000002000e0", "hex");

for (const target of ["/a.wav", "-"]) for (const explicit of [false, true]) {
  it(`exports WAV language to FFmetadata: ${target}, forced=${explicit}`, async () => {
    const volume = Volume.fromJSON(target === "-" ? {} : { [target]: bytes });
    const args = ["-v", "error", ...(explicit ? ["-f", "wav"] : []), "-i", target, "-f", "ffmetadata", "-"];
    let output = "", diagnostic = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {
        if (target === "-") for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
      })(),
      stdout: { async write(chunk: Uint8Array) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk: Uint8Array) { diagnostic += new TextDecoder().decode(chunk); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, diagnostic);
    let syncOutput = "";
    assert.equal(evalSyncFfmpeg(target === "-" ? bytes : undefined, ["-y", ...args.slice(0, -1), "/out.meta"],
      () => bytes, (_path, value) => { syncOutput = new TextDecoder().decode(value); return true; }), "");
    for (const text of [output, syncOutput]) {
      const [header, ...lines] = text.trim().split("\n");
      assert.equal(header, ";FFMETADATA1");
      const { encoder, ...tags } = Object.fromEntries(lines.map(line => line.split("=")));
      assert.ok(encoder);
      assert.deepEqual(tags, { language: "eng", ZZZZ: "unknown" });
    }
  });
}

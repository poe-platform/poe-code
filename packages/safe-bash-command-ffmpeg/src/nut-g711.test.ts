import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { nutAst } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 5.1.4 WASM NUT payloads and decoded s16le, 48000 Hz mono.
// Input sample i: (733 * i % 16384) - 8192, for 1025 samples.
for (const [codec, tag, payloadHash, decodedHash] of [
  ["pcm_alaw", "ALAW", "6d0395199803bebc8897244b92804a3d5da9a71cf6c4750b78eda7ceac00c05c", "134739144b4233bc11161b85ba0764ff034a1a228e8b8465d87292dec79a1ceb"],
  ["pcm_mulaw", "ULAW", "4caf5066c80a270a32b86e5e243b1075528a37d8ce44db8b1e91ecda0bd114e0", "53f60d7eb64d576d8fde36dca19924655b6bd52d139b803354bc82619cccea5b"],
  ["pcm_s16le", "PSD\x10", "b401e0203476450a15dc70291a4e0977a170a8e5e264556ab6d22b41b18d064e", "b401e0203476450a15dc70291a4e0977a170a8e5e264556ab6d22b41b18d064e"]
] as const) {
  it(`writes NUT ${codec} matching the independent encoded and decoded samples`, async () => {
    const input = Buffer.alloc(1025 * 2);
    for (let i = 0; i < 1025; i++) input.writeInt16LE((733 * i % 16384) - 8192, i * 2);
    const volume = Volume.fromJSON({ "/in": input });
    for (const args of [
      ["-f", "s16le", "-ar", "48000", "-ac", "1", "-i", "/in", "-c:a", codec, "-f", "nut", "/out.nut"],
      ["-i", "/out.nut", "-c:a", "pcm_s16le", "-f", "s16le", "/decoded"]
    ]) {
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        command: "ffmpeg", args: ["-v", "error", "-y", ...args], cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
    }
    const track = nutAst().parse(volume.readFileSync("/out.nut") as Buffer, { decodeAudio: false }).tracks[0]!;
    const desc = track.codecDescriptions[0]!;
    assert.equal(desc.codecName, codec);
    assert.equal(desc.formatFourCC, tag);
    assert.equal(desc.sampleRate, 48000);
    assert.equal(desc.channels, 1);
    assert.equal(track.duration, 1025);
    const payload = Buffer.concat(track.samples.map(sample => sample.data));
    assert.equal(payload.length, 1025 * (codec === "pcm_s16le" ? 2 : 1));
    assert.equal(createHash("sha256").update(payload).digest("hex"), payloadHash);
    const decoded = volume.readFileSync("/decoded") as Buffer;
    assert.equal(decoded.length, 2050);
    assert.equal(createHash("sha256").update(decoded).digest("hex"), decodedHash);
  });
}

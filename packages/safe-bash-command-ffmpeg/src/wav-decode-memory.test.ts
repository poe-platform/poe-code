import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { encodeWav } from "@poe-code/audio-ast";
import { parseWav, wavAst } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

for (const remaining of [100, 3199, 3200]) {
  it(`admits decoded WAV channels with ${remaining} bytes remaining after reading input`, async () => {
    const volume = Volume.fromJSON({ "/out.wav": "KEEP" });
    volume.writeFileSync("/in.wav", encodeWav({ sampleRate: 8000,
      channels: [new Float64Array(800).fill(1000 / 32768)] }));
    const limits = { maxMemoryBytes: Infinity };
    const wav = wavAst();
    let read = false;
    const asts = [{ ...wav, parse(bytes: Uint8Array, options: Parameters<typeof wav.parse>[1]) {
      read = true;
      const budget = options!.budget!;
      const baseline = budget.getStats().currentMemoryBytes;
      limits.maxMemoryBytes = baseline + remaining;
      const doc = wav.parse(bytes, options);
      assert.equal(budget.getStats().currentMemoryBytes - baseline, 3200);
      // The boundary under test is decoding; filtering and muxing need their own storage.
      limits.maxMemoryBytes = Infinity;
      return doc;
    } }];
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ asts, limits }), {
      command: "ffmpeg", args: ["-y", "-i", "/in.wav", "-af", "volume=0.5", "/out.wav"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.ok(read, "the memory limit must reach the decoder");
    if (remaining < 3200) {
      assert.notEqual(result.exitCode, 0);
      assert.match(stderr, /maxMemoryBytes/);
      assert.equal(volume.readFileSync("/out.wav", "utf8"), "KEEP");
    } else {
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(parseWav(volume.readFileSync("/out.wav") as Buffer).tracks[0]!.decodedAudio!.channelData[0],
        new Float32Array(800).fill(500 / 32768));
    }
  });
}

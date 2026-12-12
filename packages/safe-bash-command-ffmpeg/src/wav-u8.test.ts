import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { encodeWav } from "@poe-code/audio-ast";
import { createFfmpegCommand } from "./index.js";

it("quantizes every signed PCM16 sample to unsigned PCM8 like FFmpeg", async () => {
  const input = encodeWav({ sampleRate: 8000,
    channels: [Float64Array.from({ length: 65536 }, (_, i) => (i - 32768) / 32768)] });
  const volume = Volume.fromJSON({});
  volume.writeFileSync("/in.wav", input);
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-y", "-v", "error", "-i", "/in.wav", "-c:a", "pcm_u8", "/out.wav"],
    cwd: "/", env: {}, signal: new AbortController().signal,

    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.equal(result.exitCode, 0, stderr);
  const output = volume.readFileSync("/out.wav") as Buffer;
  let payload: Buffer | undefined;
  let format: Buffer | undefined;
  for (let offset = 12; offset + 8 <= output.length;) {
    const size = output.readUInt32LE(offset + 4);
    const chunk = output.subarray(offset + 8, offset + 8 + size);
    const tag = output.toString("ascii", offset, offset + 4);
    if (tag === "fmt ") format = chunk;
    if (tag === "data") payload = chunk;
    offset += 8 + size + (size % 2);
  }
  assert.ok(format);
  assert.equal(format.readUInt16LE(0), 1);
  assert.equal(format.readUInt16LE(14), 8);
  assert.ok(payload);
  assert.equal(payload.length, 65536);
  for (let i = 0; i < payload.length; i++) {
    assert.equal(payload[i], i >>> 8, `PCM16 sample ${i - 32768}`);
  }

  // FFmpeg n9.0.2-39-g7adfbe40dc-20261031 identified this WAV as pcm_u8 and
  // decoded every sample to (payload[i] - 128) * 256. Preserve the verified
  // container and native encoder payload without launching a reference tool.
  assert.equal(createHash("sha256").update(output).digest("hex"),
    "0c6451f96e95a83b8c700a00513799ac2abac62902c86c55d441f8f04140037e");
  assert.equal(createHash("sha256").update(payload).digest("hex"),
    "173444ecfa293433329a333289983a665c481d913e9fd1c2778b55380ca4dd31");
});

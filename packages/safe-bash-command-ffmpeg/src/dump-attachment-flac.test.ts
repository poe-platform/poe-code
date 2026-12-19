import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegLimits } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded 8 kHz mono s16 FLAC: 37 samples. FFmpeg n7.0.2 exports only
// the 34-byte STREAMINFO payload for -dump_attachment and -dump_attachment:a:0.
const input = Buffer.from(
  "664c6143800000220025002500000000000001f400f00000002598f0614cf6f300250a3163e569757a0f" +
  "fff8640800241f0280008001ffff0000000140007fff80008001ffff0000000140007fff80008001" +
  "ffff0000000140007fff80008001ffff0000000140007fff80008001ffff0000000140007fff80008001357d",
  "hex"
);
const pcm = Buffer.alloc(74);
for (let i = 0; i < 37; i++) pcm.writeInt16LE([-32768, -32767, -1, 0, 1, 16384, 32767][i % 7]!, i * 2);
const comment = Buffer.from("00000000010000000a0000005449544c453d54657374", "hex");
const tagged = Buffer.concat([input.subarray(0, 4), Buffer.from([0, 0, 0, 34]),
  input.subarray(8, 42), Buffer.from([132, 0, 0, comment.length]), comment, input.subarray(42)]);

async function run(bytes: Buffer, selector: string, limits: Partial<FfmpegLimits> = {},
  outputArgs: string[] = [], signal = new AbortController().signal) {
  const volume = Volume.fromJSON({ "/in.flac": bytes });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits }), {
    args: ["-v", "error", selector, "dump.bin", "-i", "in.flac", "-c:a", "pcm_s16le",
      ...outputArgs, "-f", "s16le", "result.raw"],
    command: "ffmpeg", cwd: "/", env: {}, signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { result, volume, stderr };
}

for (const [name, bytes] of [["plain", input], ["tagged", tagged]] as const) {
  for (const selector of ["-dump_attachment", "-dump_attachment:a:0"]) {
    it(`exports only STREAMINFO from ${name} FLAC with ${selector} and preserves PCM`, async () => {
      const { result, volume, stderr } = await run(bytes, selector);
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(volume.readFileSync("/dump.bin"), input.subarray(8, 42));
      assert.deepEqual(volume.readFileSync("/result.raw"), pcm);
    });
  }
}

it("does not dump audio STREAMINFO for a video selector", async () => {
  const { result, volume, stderr } = await run(input, "-dump_attachment:v:0");
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(volume.existsSync("/dump.bin"), false);
  assert.deepEqual(volume.readFileSync("/result.raw"), pcm);
});

it("charges only the exported STREAMINFO size to the output limit", async () => {
  const { result, volume, stderr } = await run(tagged, "-dump_attachment", { maxOutputBytes: 34 }, ["-t", "0.000125"]);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(volume.readFileSync("/dump.bin"), input.subarray(8, 42));
  assert.deepEqual(volume.readFileSync("/result.raw"), pcm.subarray(0, 2));
});

it("rejects a dump exceeding the output limit before creating the file", async () => {
  const { result, volume } = await run(input, "-dump_attachment", { maxOutputBytes: 33 });
  assert.notEqual(result.exitCode, 0);
  assert.equal(volume.existsSync("/dump.bin"), false);
});

it("honors cancellation before dumping FLAC STREAMINFO", async () => {
  await assert.rejects(run(input, "-dump_attachment", {}, [], AbortSignal.abort()), { name: "AbortError" });
});

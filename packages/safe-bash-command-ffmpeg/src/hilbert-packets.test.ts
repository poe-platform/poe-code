import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./fixtures/hilbert-packets.json" with { type: "json" };

// Recorded FFmpeg 7.0.2: mono PCM16 at 8/16/48 kHz, 33/65/129 taps,
// and 11/16 samples per packet, including final short packets.
for (const { name, args, pcmHex, framecrc } of reference.cases) {
  it(`preserves packet sizes, timestamps and checksums for ${name}`, async () => {
    const volume = Volume.fromJSON({});
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ limits: reference.limits }), {
      args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.equal(volume.readFileSync("/out", "utf8"), framecrc);

    // Independently verify every recorded packet against the analytic PCM model.
    const pcm = Buffer.from(pcmHex, "hex");
    let offset = 0;
    for (const row of framecrc.split("\n").filter(line => line && !line.startsWith("#"))) {
      const [stream, dts, pts, duration, size, checksum] = row.split(",").map(value => value.trim());
      const count = Number(duration);
      assert.deepEqual([stream, dts, pts, size], ["0", String(offset), String(offset), String(count * 2)]);
      let a = 0, b = 0;
      for (const byte of pcm.subarray(offset * 2, (offset + count) * 2)) {
        a = (a + byte) % 65521;
        b = (b + a) % 65521;
      }
      assert.equal(checksum, `0x${(b * 65536 + a).toString(16).padStart(8, "0")}`);
      offset += count;
    }
    assert.equal(offset * 2, pcm.length);
  });
}

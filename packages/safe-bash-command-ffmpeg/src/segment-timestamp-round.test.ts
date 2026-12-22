import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { createFfmpegCommand, type FfmpegLimits } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings: at 4 fps, half ticks round up, while one
// microsecond earlier rounds down. A frame on the cut goes to the next pad.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/segment-timestamp-round.json.gz", import.meta.url))).toString()) as {
  inputHex: string; limits: FfmpegLimits;
  cases: { name: string; args: string[]; timebase: string; packets: number[][] }[];
};

for (const entry of fixture.cases) {
  it(entry.name, async () => {
    const input = Buffer.from(fixture.inputHex, "hex");
    const files = new Map<string, Uint8Array>([["/in", input]]);
    let stderr = "";
    const result = await executeWithFiles(createFfmpegCommand({ limits: fixture.limits }), {
      command: "ffmpeg", args: entry.args, cwd: "/", env: {},
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, files);
    assert.equal(result.exitCode, 0, stderr);
    const lines = new TextDecoder().decode(files.get("/out")!).trim().split("\n");
    assert.ok(lines.includes(`#tb 0: ${entry.timebase}`));
    const packets = lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(Number));
    assert.deepEqual(packets, entry.packets);
    for (const packet of packets) {
      // Framecrc uses Adler-32 initialized to zero, independently of the encoder.
      let a = 0, b = 0;
      for (const byte of input.subarray(packet[2]! * 64, (packet[2]! + 1) * 64)) {
        a = (a + byte) % 65521;
        b = (b + a) % 65521;
      }
      assert.equal(packet[5], (b * 65536 + a) >>> 0);
    }
  });
}

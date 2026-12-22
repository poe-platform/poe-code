import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { executeWithVolume } from "./test-filesystem.test.js";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";

const input = readFileSync(new URL("./fixtures/mpegts-sdt-video.mp4", import.meta.url));
// FFmpeg 7.0.2: -i /in -map 0:v -c copy -omit_video_pes_length 0 -f mpegts /out.
// Twelve all-intra frames: recorded PES headers, Annex B layout and full payload hashes.
const native = JSON.parse(readFileSync(new URL("./fixtures/h264-annexb-native.json", import.meta.url), "utf8")) as {
  header: string; sha256: string; units: { offset: number; width: number; type: number }[];
}[];

for (const sync of [true, false]) for (const omit of [true, false]) {
  it(`copies native Annex B payloads and timestamps: sync=${sync}, omit PES length=${omit}`, async () => {
    const volume = Volume.fromJSON({ "/in": input });
    const args = ["-y", "-v", "error", "-i", "/in", ...(sync ? [] : ["-map", "0:v"]), "-c", "copy",
      "-an", "-omit_video_pes_length", omit ? "1" : "0", "-f", "mpegts", "/out"];
    if (sync) {
      assert.equal(evalSyncFfmpeg(args, undefined, path => volume.readFileSync(path) as Buffer,
        (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
    } else {
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
    }
    const bytes = volume.readFileSync("/out") as Buffer;
    const packets: Buffer[][] = [];
    for (let offset = 0; offset < bytes.length; offset += 188) {
      const packet = bytes.subarray(offset, offset + 188);
      assert.equal(packet[0], 0x47);
      const adaptation = (packet[3]! >>> 4) & 3;
      if ((((packet[1]! & 31) << 8) | packet[2]!) !== 256 || !(adaptation & 1)) continue;
      if (packet[1]! & 64) packets.push([]);
      packets.at(-1)!.push(packet.subarray(4 + ((adaptation & 2) ? 1 + packet[4]! : 0)));
    }
    assert.equal(packets.length, native.length);
    for (const [index, parts] of packets.entries()) {
      const packet = Buffer.concat(parts);
      const expected = native[index]!;
      const header = Buffer.from(expected.header, "hex");
      if (omit) header.writeUInt16BE(0, 4);
      assert.deepEqual(packet.subarray(0, header.length), header);
      const data = packet.subarray(header.length);
      assert.equal(createHash("sha256").update(data).digest("hex"), expected.sha256);
      for (const { offset, width, type } of expected.units) {
        assert.deepEqual([...data.subarray(offset, offset + width)], width === 4 ? [0, 0, 0, 1] : [0, 0, 1]);
        assert.equal(data[offset + width]! & 31, type);
      }
    }
  });
}

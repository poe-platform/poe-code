import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings with this PCM/SubRip Matroska input and the argv below:
// baseline PMT: AAC (0x0f), elementary/PCR PID 256; -streamid 0:300: PID 300.
// Inspect TS tables directly: the reference ffprobe crashes on these outputs.
const input = gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-streamid.mkv.gz", import.meta.url)));

test("bundled ffmpeg applies output stream IDs to MPEG-TS tables, PCR and audio packets", async t => {
  let baseline: Buffer | undefined;
  for (const pid of [256, 300]) {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stderr = "", checks = 0, reserved = 0, peak = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-i", "/in", "-map", "0:a", "-c:a", "aac", "-ar", "32000", "-b:a", "64k",
        ...(pid === 300 ? ["-streamid", "0:300"] : []), "-f", "mpegts", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const bytes = await readFuseFile(fs, "/out");
    assert.equal(bytes.length % 188, 0);
    let pmtPid = -1, tables = 0, pcrPackets = 0;
    const payloads: Uint8Array[] = [];
    for (let offset = 0; offset < bytes.length; offset += 188) {
      const packet = bytes.subarray(offset, offset + 188);
      assert.equal(packet[0], 0x47);
      const packetPid = ((packet[1]! & 31) << 8) | packet[2]!;
      const adaptation = (packet[3]! >> 4) & 3;
      if ((adaptation & 2) && packet[4]! >= 7 && (packet[5]! & 16)) {
        assert.equal(packetPid, pid, "PCR uses the selected elementary PID");
        pcrPackets++;
      }
      if (!(adaptation & 1)) continue;
      let pos = 4 + ((adaptation & 2) ? 1 + packet[4]! : 0);
      if ((packet[1]! & 64) && (packetPid === 0 || packetPid === pmtPid)) {
        pos += 1 + packet[pos]!;
        const section = packet.subarray(pos);
        if (packetPid === 0) {
          assert.equal(section[0], 0, "PAT table");
          pmtPid = ((section[10]! & 31) << 8) | section[11]!;
        } else {
          assert.equal(section[0], 2, "PMT table");
          assert.equal(((section[8]! & 31) << 8) | section[9]!, pid, "PMT PCR PID");
          const start = 12 + (((section[10]! & 15) << 8) | section[11]!);
          const end = 3 + (((section[1]! & 15) << 8) | section[2]!) - 4;
          assert.equal(section[start], 15, "AAC stream type");
          assert.equal(((section[start + 1]! & 31) << 8) | section[start + 2]!, pid, "PMT elementary PID");
          assert.equal(start + 5 + (((section[start + 3]! & 15) << 8) | section[start + 4]!), end,
            "exactly one elementary stream");
          tables++;
        }
      } else if (packetPid !== 17 && packetPid !== 8191) {
        assert.equal(packetPid, pid, "audio packets use the selected elementary PID");
        payloads.push(packet.subarray(pos));
      }
    }
    assert.ok(tables > 0 && pcrPackets > 0 && payloads.length > 0);
    const audio = Buffer.concat(payloads);
    if (baseline) assert.deepEqual(audio, baseline, "stream IDs preserve encoded audio and PES timestamps");
    else baseline = audio;
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1);
    assert.ok(peak > input.length + bytes.length);
    assert.equal(reserved, 0);
  }
});

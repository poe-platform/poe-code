import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded FFprobe 5.1.4 offsets: 68/4164, or 84/4180 with the empty info chunk.
// FFmpeg 7 reports frame durations in the PCM sample clock and in seconds.
// PCM16 at 8 kHz crosses the 4096-byte packet boundary with seven frames left.
for (const infoSize of [0, 16]) for (const channels of [1, 2]) {
  test(`bundled ffprobe retains CAF frame packet positions and durations: channels=${channels}, info=${infoSize}`, async t => {
    const header = Buffer.from("636166660001000064657363000000000000002040bf4000000000006c70636d0000000000000002000000010000000100000010", "hex");
    header.writeUInt32BE(channels * 2, 36);
    header.writeUInt32BE(channels, 44);
    const info = infoSize ? Buffer.from("696e666f000000000000000400000000", "hex") : Buffer.alloc(0);
    const dataHeader = Buffer.from("64617461000000000000000000000000", "hex");
    const data = Uint8Array.from({ length: 4096 + 14 * channels }, (_, index) => index & 255);
    dataHeader.writeBigUInt64BE(BigInt(data.length + 4), 4);
    const bytes = Buffer.concat([header, info, dataHeader, data]);
    const samples = 2048 / channels;
    const expected = { frames: [
      { pts: 0, duration: samples, duration_time: channels === 1 ? "0.256000" : "0.128000",
        nb_samples: samples, pkt_pos: String(68 + infoSize), pkt_size: "4096" },
      { pts: samples, duration: 7, duration_time: "0.000875",
        nb_samples: 7, pkt_pos: String(4164 + infoSize), pkt_size: String(14 * channels) }
    ] };
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in.caf", bytes);
    const command = createFfprobeCommand({ limits: {
      maxInputBytes: bytes.length, maxOutputBytes: 4096, memoryBytes: 64 * 1024 * 1024
    } });
    for (const input of ["/in.caf", "pipe:0"]) for (const explicit of [false, true]) {
      let stdout = "", stderr = "", reserved = 0, checks = 0;
      const result = await command.execute({
        command: "ffprobe", args: ["-v", "error", ...(explicit ? ["-f", "caf"] : []),
          "-show_entries", "frame=pts,duration,duration_time,nb_samples,pkt_pos,pkt_size", "-of", "json", input],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {
          assert.equal(input, "pipe:0", "file input must not consume stdin");
          for (let offset = 0; offset < bytes.length; offset += 127) yield bytes.subarray(offset, offset + 127);
        } },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(size) { reserved += size; return () => { reserved -= size; }; } }
      });
      const label = `${input}, explicit=${explicit}`;
      assert.equal(result.exitCode, 0, `${label}: ${stderr}`);
      assert.equal(stderr, "", label);
      assert.deepEqual(JSON.parse(stdout), expected, label);
      assert.equal(reserved, 0, "execution releases its memory reservation");
      assert.ok(checks > 0, "execution checks the caller CPU budget");
    }
  });
}

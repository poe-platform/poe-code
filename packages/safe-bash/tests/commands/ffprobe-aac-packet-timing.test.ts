import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfprobeCommand } from "../../src/commands/ffprobe/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

// Recorded FFprobe 8.0.1 output for the existing AAC fixtures. Its MOV demuxer
// retains stored fragment durations, unlike 7.0.2's AAC duration fallback.
// fragmented-aac: 0.5 s mono sine, 22050 Hz, AAC, frag_keyframe+empty_moov.
// aac-copy: ordinary 48000 Hz M4A with one encoder-priming packet.
for (const [file, count, rate, firstPts, lastDuration, durationTs, duration, firstSize, firstPos, lastSize, lastPos] of [
  ["fragmented-aac.mp4", 12, 22050, 0, 785, 12049, "0.546440", "495", "944", "328", "4675"],
  ["aac-copy.m4a", 35, 48000, -1024, 768, 34560, "0.720000", "205", "44", "172", "6503"]
] as const) {
  test(`bundled ffprobe retains stored AAC packet timing: ${file}`, async t => {
    const bytes = readFileSync(new URL(`../fixtures/aac-packet-timing/${file}`, import.meta.url));
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/input", bytes);
    const command = createFfprobeCommand({ limits: {
      memoryBytes: 32 * 1024 * 1024, maxInputBytes: bytes.length,
      maxOutputBytes: 65536, timeoutMs: 1000
    } });
    for (const input of ["/input", "pipe:0"]) {
      let stdout = "", stderr = "";
      const result = await command.execute({
        command: "ffprobe", args: ["-v", "error", "-select_streams", "a", "-count_packets",
          "-show_entries", "packet=pts,dts,duration,size,pos:stream=time_base,duration_ts,duration,nb_read_packets:format=duration",
          "-of", "json", input],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {
          assert.equal(input, "pipe:0");
          for (let offset = 0; offset < bytes.length; offset += 71) yield bytes.subarray(offset, offset + 71);
        } },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const probe = JSON.parse(stdout);
      assert.deepEqual(probe.streams, [{ time_base: `1/${rate}`, duration_ts: durationTs,
        duration, nb_read_packets: String(count) }]);
      assert.deepEqual(probe.format, { duration });
      assert.deepEqual(probe.packets.map((packet: { pts: number; dts: number; duration: number }) =>
        [packet.pts, packet.dts, packet.duration]), Array.from({ length: count }, (_, i) =>
        [firstPts + i * 1024, firstPts + i * 1024, i === count - 1 ? lastDuration : 1024]));
      assert.equal(probe.packets[0].size, firstSize);
      assert.equal(probe.packets[0].pos, firstPos);
      assert.equal(probe.packets.at(-1).size, lastSize);
      assert.equal(probe.packets.at(-1).pos, lastPos);
    }
  });
}

import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: the default PAT/PMT program number is 1;
// -program program_num=42:title=Local:st=0 sets both to 42.
// Read the transport tables directly: ffprobe is not the reference for this case.
for (const program of [undefined, 42]) {
  test(`bundled ffmpeg writes MPEG-TS program ${program ?? "default"} in PAT and PMT`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = new Uint8Array(4096);
    await writeFuseFile(fs, "/in", input);
    let stderr = "", checks = 0, reserved = 0, peak = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-f", "s16le", "-ar", "32000", "-ac", "1", "-i", "/in",
        "-map", "0:a", "-c:a", "aac", "-ar", "32000", "-b:a", "64k",
        ...(program === undefined ? [] : ["-program", `program_num=${program}:title=Local:st=0`]),
        "-f", "mpegts", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: {
        reserve(bytes) {
          reserved += bytes;
          peak = Math.max(peak, reserved);
          return () => { reserved -= bytes; };
        }
      }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.ok(output.length > 0);
    assert.equal(output.length % 188, 0);
    const sections = new Map<number, Buffer[]>();
    for (let offset = 0; offset < output.length; offset += 188) {
      const packet = output.subarray(offset, offset + 188);
      assert.equal(packet[0], 0x47, "transport packet sync byte");
      const pid = packet.readUInt16BE(1) & 0x1fff;
      if (!(packet[1]! & 0x40) || !(packet[3]! & 0x10)) continue;
      let start = 4;
      if (packet[3]! & 0x20) start += 1 + packet[4]!;
      // PAT and PMT each fit in a single packet for this one-stream input.
      if (pid !== 0 && pid !== 0x1000) continue;
      start += 1 + packet[start]!;
      const length = 3 + (packet.readUInt16BE(start + 1) & 0x0fff);
      assert.ok(start + length <= packet.length);
      const entries = sections.get(pid) ?? [];
      entries.push(packet.subarray(start, start + length));
      sections.set(pid, entries);
    }
    const pats = sections.get(0);
    assert.ok(pats?.length, "PAT is present");
    for (const pat of pats) {
      assert.equal(pat[0], 0, "PAT table ID");
      assert.equal(pat.length, 16, "one program in PAT");
      assert.equal(pat.readUInt16BE(8), program ?? 1, "PAT program number");
      const pmts = sections.get(pat.readUInt16BE(10) & 0x1fff);
      assert.ok(pmts?.length, "PAT points to a PMT");
      for (const pmt of pmts) {
        assert.equal(pmt[0], 2, "PMT table ID");
        assert.equal(pmt.readUInt16BE(3), program ?? 1, "PMT program number");
        const streamOffset = 12 + (pmt.readUInt16BE(10) & 0x0fff);
        assert.equal(pmt[streamOffset], 0x0f, "program contains the AAC stream");
      }
    }
    assert.deepEqual(await readFuseFile(fs, "/in"), input);
    assert.ok(checks > 0);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  });
}

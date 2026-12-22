import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const input = readFileSync(new URL("./fixtures/ffmpeg-mpegts-nit.m4a", import.meta.url));

// Recorded FFmpeg 7.0.2 sections (including CRCs) and AAC payload for this input.
// Program zero advertises PID 16; the ordinary service remains on PMT PID 4096.
for (const nit of [false, true]) {
  test(`bundled ffmpeg preserves AAC and service tables with nit=${nit}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-i", "/in", "-map", "0:a", "-c", "copy",
        ...(nit ? ["-mpegts_flags", "nit"] : []), "-f", "mpegts", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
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
    assert.equal(stderr, "");
    assert.ok(checks > 0);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, nit ? 9024 : 8648);
    const sections = new Map<number, string[]>();
    const counters = new Map<number, number>();
    const audio: Buffer[] = [];
    for (let offset = 0; offset < output.length; offset += 188) {
      const packet = output.subarray(offset, offset + 188);
      assert.equal(packet[0], 0x47);
      const pid = ((packet[1]! & 31) << 8) | packet[2]!;
      const adaptation = (packet[3]! >> 4) & 3;
      assert.ok(adaptation & 1);
      assert.equal(packet[3]! & 15, counters.get(pid) ?? 0);
      counters.set(pid, ((packet[3]! & 15) + 1) & 15);
      let start = 4 + (adaptation & 2 ? 1 + packet[4]! : 0);
      if (pid === 256) {
        if (packet[1]! & 64) start += 9 + packet[start + 8]!;
        audio.push(packet.subarray(start));
      } else {
        assert.ok(packet[1]! & 64);
        start += 1 + packet[start]!;
        const length = 3 + ((packet[start + 1]! & 15) << 8) + packet[start + 2]!;
        const values = sections.get(pid) ?? [];
        values.push(packet.subarray(start, start + length).toString("hex"));
        sections.set(pid, values);
      }
    }
    assert.deepEqual(sections.get(0), Array(3).fill(nit
      ? "00b0110001c10000000000100001f00041e29ee1"
      : "00b00d0001c100000001f0002ab104b2"));
    assert.deepEqual(sections.get(16), nit
      ? Array(2).fill("40f020ff01c10000f008400646466d706567f00b0001ff01f0054103000101595bab80")
      : undefined);
    assert.deepEqual(sections.get(17), Array(2).fill(
      "42f0250001c10000ff01ff0001fc80144812010646466d70656709536572766963653031777c43ca"));
    assert.deepEqual(sections.get(4096), Array(3).fill(
      "02b0180001c10000e100f0000fe100f0060a04756e6400152c6928"));
    assert.equal(sections.size, nit ? 4 : 3);
    assert.equal(createHash("sha256").update(Buffer.concat(audio)).digest("hex"),
      "62f7cae9d59c82f6a34706d5c2ade132898dbde47d8b482d4d69b57795431215");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  });
}

test("bundled ffmpeg charges NIT packets against the file limit", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", input);
  let stderr = "", reserved = 0;
  // The ordinary stream fits, but adding the two 188-byte NIT packets does not.
  const result = await createFfmpegCommand({ limits: { maxFileBytes: 8648 } }).execute({
    command: "ffmpeg", args: ["-v", "error", "-i", "/in", "-map", "0:a", "-c", "copy",
      "-mpegts_flags", "nit", "-f", "mpegts", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  });
  assert.equal(result.exitCode, 1);
  assert.ok(stderr.includes("file write limit exceeded"), stderr);
  assert.equal(reserved, 0);
  assert.equal((await readFuseFile(fs, "/out")).length, 0);
});

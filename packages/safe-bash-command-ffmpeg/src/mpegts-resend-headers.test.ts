import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 records identical bytes with and without the one-shot flag.
const fixture: { inputBase64: string; payloadSha256: string } =
  JSON.parse(readFileSync(new URL("./fixtures/mpegts-resend-headers.json", import.meta.url), "utf8"));

for (const sync of [false, true]) {
  it(`accepts initial resend_headers without changing MPEG-TS bytes (${sync ? "sync" : "async"})`, async () => {
    let baseline: Buffer | undefined;
    for (const flags of [[], ["resend_headers"], ["+resend_headers"], ["1"],
      ["resend_headers", "-resend_headers"], ["resend_headers-resend_headers"],
      ["resend_headers", "0"], ["system_b+resend_headers-system_b"], ["5", "-4"]]) {
      const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.inputBase64, "base64") });
      const args = ["-v", "error", "-i", "/in", ...(sync ? [] : ["-map", "0:a"]), "-c", "copy",
        ...flags.flatMap(flag => ["-mpegts_flags", flag]), "-f", "mpegts", "/out"];
      if (sync) {
        assert.equal(evalSyncFfmpeg(args, undefined, path => volume.existsSync(path) ? volume.readFileSync(path) as Buffer : undefined,
          (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
      } else {
        let stderr = "";
        const result = await executeWithVolume(createFfmpegCommand(), {
          command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        }, volume);
        assert.equal(result.exitCode, 0, stderr);
      }
      const bytes = volume.readFileSync("/out") as Buffer;
      baseline ??= bytes;
      assert.deepEqual(bytes, baseline);
      const pat: number[] = [], pmt: number[] = [], payloads: Buffer[] = [];
      for (let offset = 0; offset < bytes.length; offset += 188) {
        const packet = bytes.subarray(offset, offset + 188);
        assert.equal(packet.length, 188);
        assert.equal(packet[0], 0x47);
        const pid = packet.readUInt16BE(1) & 8191;
        const adaptation = packet[3]! >> 4 & 3;
        if (!(adaptation & 1)) continue;
        let start = 4 + (adaptation & 2 ? 1 + packet[4]! : 0);
        if (pid === 0 || pid === 4096) {
          start += 1 + packet[start]!;
          assert.equal(packet[start], pid === 0 ? 0 : 2);
          (pid === 0 ? pat : pmt).push(offset / 188);
        }
        if (pid !== 256) continue;
        if (packet[1]! & 64) {
          assert.equal(packet.readUIntBE(start, 4), 0x1c0);
          start += 9 + packet[start + 8]!;
        }
        payloads.push(packet.subarray(start));
      }
      assert.equal(pat[0], 1, "initial PAT precedes media");
      assert.equal(pmt[0], 2, "initial PMT precedes media");
      assert.equal(pat.length, 3);
      assert.deepEqual(pmt, pat.map(index => index + 1));
      assert.equal(createHash("sha256").update(Buffer.concat(payloads)).digest("hex"), fixture.payloadSha256);
    }
  });
}

it("retains output, memory, and work limits with resend_headers", async () => {
  for (const limits of [{ maxOutputBytes: 1000 }, { maxMemoryBytes: 1000 }, { maxCpuMs: -1 }]) {
    const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.inputBase64, "base64"), "/out": "unchanged" });
    let stderr = "";
    const execution = executeWithVolume(createFfmpegCommand({ limits }), {
      command: "ffmpeg", args: ["-y", "-i", "/in", "-c", "copy", "-mpegts_flags", "resend_headers", "-f", "mpegts", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    if ("maxCpuMs" in limits) {
      await assert.rejects(execution, { limitName: "maxCpuMs" });
    } else {
      assert.equal((await execution).exitCode, 1);
      assert.ok(stderr.toLowerCase().includes("limit") || stderr.includes("budget"), stderr);
    }
    assert.equal(volume.readFileSync("/out", "utf8"), "unchanged");
  }
});

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 SDT and encoded AAC payload digest; no native tool execution.
const fixture: { inputBase64: string; sdtHex: string; payloadSha256: string } =
  JSON.parse(readFileSync(new URL("./fixtures/mpegts-original-network-id.json", import.meta.url), "utf8"));

for (const sync of [false, true]) {
  it(`writes the recorded original network ID without changing other packets (sync=${sync})`, async () => {
    let baseline: Buffer | undefined;
    for (const value of [undefined, "513", "1", "65535", "0", "-1", "65536", "1.5", "bad", "", undefined]) {
      const valid = value === undefined || ["513", "1", "65535"].includes(value);
      const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.inputBase64, "base64"), "/out": "unchanged" });
      const args = ["-y", "-v", "error", "-i", "/in", ...(sync ? [] : ["-map", "0:a"]), "-c", "copy",
        ...(value === undefined ? [] : ["-mpegts_original_network_id", value]), "-f", "mpegts", "/out"];
      if (sync) {
        const result = evalSyncFfmpeg(args, undefined, path => volume.readFileSync(path) as Buffer,
          (path, bytes) => { volume.writeFileSync(path, bytes); return true; });
        if (valid) assert.equal(result, "");
        else assert.notEqual(result, "");
      } else {
        let stderr = "";
        const result = await executeWithVolume(createFfmpegCommand(), {
          command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        }, volume);
        assert.equal(result.exitCode, valid ? 0 : 1, stderr);
        if (!valid) assert.match(stderr, /mpegts_original_network_id/);
      }
      if (!valid) {
        assert.equal(volume.readFileSync("/out", "utf8"), "unchanged");
        continue;
      }
      const bytes = volume.readFileSync("/out") as Buffer;
      baseline ??= bytes;
      assert.equal(bytes.length, baseline.length);
      const payload = createHash("sha256");
      let tables = 0;
      for (let offset = 0; offset < bytes.length; offset += 188) {
        const packet = bytes.subarray(offset, offset + 188);
        const pid = packet.readUInt16BE(1) & 8191;
        let start = 4 + (packet[3]! & 32 ? 1 + packet[4]! : 0);
        if (pid === 17) {
          start += 1 + packet[start]!;
          const section = packet.subarray(start, start + 3 + (packet.readUInt16BE(start + 1) & 4095));
          if (value === "513") assert.equal(section.toString("hex"), fixture.sdtHex);
          assert.equal(section.readUInt16BE(8), value === undefined ? 65281 : Number(value));
          assert.equal(section.readUInt16BE(3), 1, "transport ID");
          assert.equal(section.readUInt16BE(11), 1, "service ID");
          tables++;
        } else {
          assert.deepEqual(packet, baseline.subarray(offset, offset + 188));
        }
        if (pid !== 256 || !(packet[3]! & 16)) continue;
        if (packet[1]! & 64) start += 9 + packet[start + 8]!;
        payload.update(packet.subarray(start));
      }
      assert.ok(tables > 0);
      assert.equal(payload.digest("hex"), fixture.payloadSha256);
    }
  });
}

it("preserves the destination when network-ID output exceeds resource limits", async () => {
  for (const limits of [{ maxOutputBytes: 1000 }, { maxMemoryBytes: 1000 }]) {
    const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.inputBase64, "base64"), "/out": "unchanged" });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ limits }), {
      command: "ffmpeg",
      args: ["-y", "-i", "/in", "-c", "copy", "-mpegts_original_network_id", "513", "-f", "mpegts", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 1);
    assert.match(stderr, /[Ll]imit|budget/);
    assert.equal(volume.readFileSync("/out", "utf8"), "unchanged");
  }
});

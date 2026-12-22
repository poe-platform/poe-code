import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const input = readFileSync(new URL("./fixtures/ffmpeg-mpegts-nit.m4a", import.meta.url));

// FFmpeg 7.0.2 recordings: SDT section CRCs for the six named/numeric controls.
for (const [name, type, crc] of [
  ["teletext", 3, "7172f297"],
  ["advanced_codec_digital_radio", 10, "e82fe196"],
  ["mpeg2_digital_hdtv", 17, "4709c922"],
  ["advanced_codec_digital_sdtv", 22, "cc7dccb0"],
  ["advanced_codec_digital_hdtv", 25, "5f330c56"],
  ["hevc_digital_hdtv", 31, "5520dfb1"]
] as const) {
  test(`bundled ffmpeg accepts MPEG-TS service type ${name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    const outputs: Buffer[] = [];
    for (const value of [name, String(type)]) {
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-y", "-i", "/in", "-map", "0:a", "-c", "copy",
          "-mpegts_service_type", value, "-f", "mpegts", "/out"],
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
      outputs.push(Buffer.from(await readFuseFile(fs, "/out")));
    }
    assert.deepEqual(outputs[0], outputs[1]);
    let firstSdt: Buffer | undefined;
    const audio: Buffer[] = [];
    for (let offset = 0; offset < outputs[0]!.length; offset += 188) {
      const packet = outputs[0]!.subarray(offset, offset + 188);
      assert.equal(packet[0], 0x47);
      const pid = ((packet[1]! & 31) << 8) | packet[2]!;
      const adaptation = (packet[3]! >> 4) & 3;
      if (!(adaptation & 1)) continue;
      let start = 4 + (adaptation & 2 ? 1 + packet[4]! : 0);
      if (pid === 17 && !firstSdt && (packet[1]! & 64)) {
        start += 1 + packet[start]!;
        const length = 3 + (packet.readUInt16BE(start + 1) & 4095);
        firstSdt = packet.subarray(start, start + length);
      } else if (pid === 256) {
        if (packet[1]! & 64) start += 9 + packet[start + 8]!;
        audio.push(packet.subarray(start));
      }
    }
    assert.equal(firstSdt?.toString("hex"),
      `42f0250001c10000ff01ff0001fc80144812${type.toString(16).padStart(2, "0")}0646466d70656709536572766963653031${crc}`);
    assert.equal(createHash("sha256").update(Buffer.concat(audio)).digest("hex"),
      "62f7cae9d59c82f6a34706d5c2ade132898dbde47d8b482d4d69b57795431215");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  });
}

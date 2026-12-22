import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 outputs; inspect TS fields without running a reference tool.
const fixtures: { codec: string; inputBase64: string; payloadSha256: string; pesLengths: number[] }[] =
  JSON.parse(readFileSync(new URL("./fixtures/mpegts-system-b.json", import.meta.url), "utf8"));

for (const fixture of fixtures) {
  for (const sync of [false, true]) {
    it(`copies ${fixture.codec} with DVB flags (${sync ? "sync" : "async"})`, async () => {
      let baseline: Buffer | undefined;
      for (const [flags, systemB] of [
        [[], false], [["system_b"], true], [["+system_b"], true], [["4"], true],
        [["system_b", "-system_b"], false], [["system_b-system_b"], false],
        [["+system_b", "0"], false], [["latm+system_b-latm"], true]
      ] as const) {
        const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.inputBase64, "base64") });
        const args = ["-v", "error", "-i", "/in", ...(sync ? [] : ["-map", "0:a"]), "-c", "copy",
          ...flags.flatMap(flag => ["-mpegts_flags", flag]), "-f", "mpegts", "/out"];
        if (sync) {
          assert.equal(evalSyncFfmpeg(args, undefined,
            path => volume.existsSync(path) ? volume.readFileSync(path) as Buffer : undefined,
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
        if (fixture.codec === "aac" || !systemB) assert.deepEqual(bytes, baseline);
        const payloads: Buffer[] = [], lengths: number[] = [];
        let pmts = 0;
        for (let offset = 0; offset < bytes.length; offset += 188) {
          const packet = bytes.subarray(offset, offset + 188);
          assert.equal(packet[0], 0x47);
          const pid = packet.readUInt16BE(1) & 8191;
          const adaptation = packet[3]! >> 4 & 3;
          if (!(adaptation & 1)) continue;
          let k = 4 + (adaptation & 2 ? 1 + packet[4]! : 0);
          if (pid === 4096) {
            k += 1 + packet[k]!;
            const entry = k + 12;
            const ac3 = fixture.codec === "ac3";
            assert.equal(packet[entry], ac3 ? systemB ? 6 : 0x81 : 15);
            const length = packet.readUInt16BE(entry + 3) & 4095;
            assert.equal(packet.subarray(entry + 5, entry + 5 + length).toString("hex"),
              (ac3 ? "050441432d33" + (systemB ? "6a03c04008" : "") : "") + "0a04756e6400");
            pmts++;
          } else {
            assert.deepEqual(packet, baseline.subarray(offset, offset + 188));
          }
          if (pid !== 256) continue;
          if (packet[1]! & 64) {
            assert.equal(packet.readUIntBE(k, 4), fixture.codec === "ac3" ? 0x1bd : 0x1c0);
            lengths.push(packet.readUInt16BE(k + 4));
            k += 9 + packet[k + 8]!;
          }
          payloads.push(packet.subarray(k));
        }
        assert.ok(pmts > 0);
        assert.deepEqual(lengths, fixture.pesLengths);
        assert.equal(createHash("sha256").update(Buffer.concat(payloads)).digest("hex"), fixture.payloadSha256);
      }
    });
  }
}

it("does not publish DVB AC-3 output when its budget is exceeded", async () => {
  for (const limits of [{ maxOutputBytes: 1000 }, { maxMemoryBytes: 1000 }]) {
    const volume = Volume.fromJSON({ "/in": Buffer.from(fixtures[0]!.inputBase64, "base64"), "/out": "unchanged" });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ limits }), {
      command: "ffmpeg",
      args: ["-y", "-i", "/in", "-c", "copy", "-mpegts_flags", "system_b", "-f", "mpegts", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 1);
    assert.match(stderr, /[Ll]imit|budget/);
    assert.equal(volume.readFileSync("/out", "utf8"), "unchanged");
  }
});

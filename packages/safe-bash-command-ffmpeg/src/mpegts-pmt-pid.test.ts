import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/mpegts-pmt.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 PAT/PMT sections; baseline hashes preserve existing
// media payloads, including the muxer’s H.264 Annex-B framing.
for (const sync of [false, true]) {
  for (const row of cases) {
    it(`copies ${row.kind} with PMT PID ${row.pmtPid} (sync=${sync})`, async () => {
      const input = readFileSync(new URL(`./fixtures/${row.input}`, import.meta.url));
      const volume = Volume.fromJSON({ "/input.mp4": input });
      await run(volume, ["-y", "-i", "/input.mp4", row.kind === "video" ? "-an" : "-vn", "-c", "copy", "-mpegts_pmt_start_pid", String(row.pmtPid),
        "-f", "mpegts", "/out.ts"], sync, true);
      const output = volume.readFileSync("/out.ts") as Buffer;
      const elementary = createHash("sha256");
      let pats = 0, pmts = 0;
      for (let offset = 0; offset < output.length; offset += 188) {
        const packet = output.subarray(offset, offset + 188);
        assert.equal(packet[0], 0x47);
        const pid = ((packet[1]! & 31) << 8) | packet[2]!;
        assert.notEqual(pid, 4096);
        if (pid === 256 && (packet[3]! & 16)) {
          let start = packet[3]! & 32 ? 5 + packet[4]! : 4;
          if (packet[1]! & 64) start += 9 + packet[start + 8]!;
          elementary.update(packet.subarray(start));
        }
        if (pid !== 0 && pid !== row.pmtPid) continue;
        assert.equal(packet[3]! & 15, (pid === 0 ? pats++ : pmts++) % 16);
        const expected = Buffer.from(pid === 0 ? row.pat : row.pmt, "hex");
        assert.deepEqual(packet.subarray(5, 5 + expected.length), expected);
      }
      assert.ok(pats > 1);
      assert.equal(pmts, pats);
      assert.equal(elementary.digest("hex"), row.baselinePayloadSha256);
    });
  }
  it(`honors independent elementary and PMT PIDs (sync=${sync})`, async () => {
    const input = readFileSync(new URL(`./fixtures/${cases[0]!.input}`, import.meta.url));
    const volume = Volume.fromJSON({ "/input.mp4": input });
    await run(volume, ["-y", "-i", "/input.mp4", "-c", "copy", "-mpegts_start_pid", "4096",
      "-mpegts_pmt_start_pid", "0x258", "-f", "mpegts", "/out.ts"], sync, true);
    const output = volume.readFileSync("/out.ts") as Buffer;
    const pmt = output.subarray(188 * 2 + 5);
    assert.equal(pmt.readUInt16BE(8) & 8191, 4096);
    assert.equal(pmt.readUInt16BE(13) & 8191, 4096);
  });
  it(`rejects invalid and colliding PMT PIDs before publication (sync=${sync})`, async () => {
    const input = readFileSync(new URL(`./fixtures/${cases[0]!.input}`, import.meta.url));
    for (const value of ["31", "8187", "256", "1.5", "bad", ""]) {
      const volume = Volume.fromJSON({ "/input.mp4": input, "/out.ts": "KEEP" });
      await run(volume, ["-y", "-i", "/input.mp4", "-c", "copy", "-mpegts_pmt_start_pid", value,
        "-f", "mpegts", "/out.ts"], sync, false);
      assert.equal(volume.readFileSync("/out.ts", "utf8"), "KEEP");
    }
  });
}

async function run(volume: InstanceType<typeof Volume>, args: string[], sync: boolean, success: boolean) {
  if (sync) {
    assert.equal(evalSyncFfmpeg(args, undefined, path => volume.readFileSync(path) as Buffer,
      (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), success ? "" : undefined);
    return;
  }
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal(result.exitCode === 0, success, stderr);
}

it("keeps PMT output within CPU, memory and output budgets before publication", async () => {
  const input = readFileSync(new URL(`./fixtures/${cases[0]!.input}`, import.meta.url));
  for (const limits of [{ maxOutputBytes: 564 }, { maxMemoryBytes: 1000 }, { maxCpuMs: -1 }]) {
    const volume = Volume.fromJSON({ "/input.mp4": input, "/out.ts": "KEEP" });
    let stderr = "";
    const execution = executeWithVolume(createFfmpegCommand({ limits }), {
      command: "ffmpeg", args: ["-y", "-i", "/input.mp4", "-c", "copy", "-mpegts_pmt_start_pid", "600", "/out.ts"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    if (limits.maxCpuMs !== undefined) {
      await assert.rejects(execution, { name: "MediaLimitExceededError", limitName: "maxCpuMs" });
    } else {
      const result = await execution;
      assert.equal(result.exitCode, 1);
      assert.match(stderr, /[Ll]imit|budget/);
    }
    assert.equal(volume.readFileSync("/out.ts", "utf8"), "KEEP");
  }
});

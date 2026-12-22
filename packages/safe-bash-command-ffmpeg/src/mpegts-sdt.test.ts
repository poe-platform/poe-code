import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Packet positions from FFmpeg 7.0.2. Non-SDT hashes retain the previous media,
// timestamps and program tables byte for byte.
for (const row of [
  { file: "mpegts-service.m4a", map: "0:a", positions: [0, 37], hash: "15e8dfcbf13cd2d93e23843dd5863c9c93f6c89ef01a2802413132e7314c7d7f" },
  { file: "mpegts-sdt-video.mp4", map: "0:v", positions: [0, 21, 38], hash: "2a6240d3836f4d5799bd1974132255eea576d2a76595b70533c1200f2bf094ab" }
]) for (const sync of [false, true]) {
  it(`repeats default SDT for ${row.map} (sync=${sync})`, async () => {
    const input = readFileSync(new URL(`./fixtures/${row.file}`, import.meta.url));
    const volume = Volume.fromJSON({ "/in": input });
    const args = ["-v", "error", "-i", "/in", ...(sync ? [row.map === "0:v" ? "-an" : "-vn"] : ["-map", row.map]), "-c", "copy", "-f", "mpegts", "/out"];
    if (sync) {
      assert.equal(evalSyncFfmpeg(args, undefined,
        path => volume.existsSync(path) ? volume.readFileSync(path) as Buffer : undefined,
        (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
    } else {
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
    }
    const bytes = volume.readFileSync("/out") as Buffer;
    const positions: number[] = [];
    const hash = createHash("sha256");
    let section: Buffer | undefined;
    for (let offset = 0; offset < bytes.length; offset += 188) {
      const packet = bytes.subarray(offset, offset + 188);
      assert.equal(packet[0], 0x47);
      if ((packet.readUInt16BE(1) & 8191) !== 17) { hash.update(packet); continue; }
      assert.equal(packet[3]! & 15, positions.length);
      positions.push(offset / 188);
      section ??= packet.subarray(4);
      assert.deepEqual(packet.subarray(4), section);
    }
    assert.deepEqual(positions, row.positions);
    assert.equal(hash.digest("hex"), row.hash);
  });
}

it("includes repeated SDT bytes in the output limit before publishing", async () => {
  const input = readFileSync(new URL("./fixtures/mpegts-service.m4a", import.meta.url));
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: { maxOutputBytes: 45 * 188 } }), {
    args: ["-y", "-v", "error", "-i", "/in", "-map", "0:a", "-c", "copy", "-f", "mpegts", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.notEqual(result.exitCode, 0);
  assert.match(stderr, /maxOutputBytes/);
  assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
});

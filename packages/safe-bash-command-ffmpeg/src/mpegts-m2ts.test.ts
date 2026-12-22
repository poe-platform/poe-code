import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const input = readFileSync(new URL("./fixtures/mpegts-sdt-video.mp4", import.meta.url));

async function run(volume: Volume, args: string[], sync: boolean, limits = {}) {
  if (sync) return evalSyncFfmpeg(args, undefined,
    path => volume.existsSync(path) ? volume.readFileSync(path) as Buffer : undefined,
    (path, bytes) => { volume.writeFileSync(path, bytes); return true; }) === "";
  const result = await executeWithVolume(createFfmpegCommand({ limits }), {
    args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
  } as never, volume);
  return result.exitCode === 0;
}

for (const sync of [false, true]) {
  for (const mode of ["0", "1"]) it(`writes ${mode === "1" ? "M2TS" : "TS"} packets (sync=${sync})`, async () => {
    const volume = Volume.fromJSON({ "/in": input });
    assert.equal(await run(volume, ["-i", "/in", ...(sync ? ["-an"] : ["-map", "0:v"]), "-c", "copy",
      "-mpegts_m2ts_mode", mode, "-f", "mpegts", "/out"], sync), true);
    const bytes = volume.readFileSync("/out") as Buffer;
    const stride = mode === "1" ? 192 : 188;
    assert.equal(bytes.length, mode === "1" ? 12288 : 10340);
    const counts = new Map<number, number>();
    for (let offset = 0; offset < bytes.length; offset += stride) {
      const start = offset + stride - 188;
      assert.equal(bytes[start], 0x47);
      const pid = bytes.readUInt16BE(start + 1) & 8191;
      counts.set(pid, (counts.get(pid) ?? 0) + 1);
    }
    assert.deepEqual([...counts], mode === "1"
      ? [[17, 3], [0, 12], [256, 12], [4113, 28], [8191, 9]]
      : [[17, 3], [0, 12], [4096, 12], [256, 28]]);
    if (mode === "1") assert.equal(bytes.readUInt32BE(0), 247416354);
  });
  it(`rejects an invalid M2TS mode without overwriting output (sync=${sync})`, async () => {
    const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
    assert.equal(await run(volume, ["-y", "-i", "/in", "-c", "copy", "-mpegts_m2ts_mode", "invalid", "-f", "mpegts", "/out"], sync), false);
    assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
  });
}

it("rejects M2TS padding beyond the output budget without overwriting output", async () => {
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  assert.equal(await run(volume, ["-y", "-i", "/in", "-map", "0:v", "-c", "copy", "-mpegts_m2ts_mode", "1", "-f", "mpegts", "/out"], false,
    { maxOutputBytes: 12287 }), false);
  assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
});

for (const sync of [false, true]) it(`selects M2TS from the filename unless explicitly disabled (sync=${sync})`, async () => {
  for (const mode of [undefined, "-1", "0"]) {
    const volume = Volume.fromJSON({ "/in": input });
    assert.equal(await run(volume, ["-i", "/in", "-an", "-c", "copy",
      ...(mode === undefined ? [] : ["-mpegts_m2ts_mode", mode]), "/out.m2ts"], sync), true);
    const bytes = volume.readFileSync("/out.m2ts") as Buffer;
    assert.equal(bytes.length, mode === "0" ? 10340 : 12288);
    assert.equal(bytes[mode === "0" ? 0 : 4], 0x47);
  }
});

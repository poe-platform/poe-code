import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { executeWithVolume } from "./test-filesystem.test.js";
import { createFfmpegCommand } from "./index.js";

const samples = Array.from({ length: 23 }, (_, i) => 97 * i - 1000);
const input = Buffer.alloc(23 * 4);
for (const [i, sample] of samples.entries()) {
  input.writeInt16LE(sample, i * 4);
  input.writeInt16LE(2000 - 83 * i, i * 4 + 2);
}

// Recorded FFmpeg packets: coarse clock before/after rate reinterpretation.
for (const [size, rate, after, timestamps] of [
  [7, 16000, false, [5, 16, 21, 27]],
  [5, 16000, false, [5, 11, 16, 21, 27]],
  [7, 12000, false, [4, 12, 20, 28]],
  [5, 12000, false, [4, 12, 16, 20, 28]],
  [7, 16000, true, [11, 16, 27, 32]],
  [5, 16000, true, [11, 16, 21, 27, 32]],
  [7, 12000, true, [8, 16, 24, 28]],
  [5, 12000, true, [8, 12, 20, 24, 28]]
] as const) {
  it(`asetrate preserves coarse-clock packets: size ${size}, rate ${rate}, clock after ${after}`, async () => {
    const clock = "asettb=1/3000,asetpts=PTS+2";
    const filter = `asetnsamples=n=${size}:p=0,${after ? `asetrate=${rate},${clock}` : `${clock},asetrate=${rate}`},channelmap=map=1|0:channel_layout=stereo,pan=mono|c0=c1`;
    const crc = size === 7
      ? ["0x49fd0a86", "0x4404072a", "0x1d0e03cd", "0x01200083"]
      : ["0x24980730", "0x2b9707b2", "0x189f0335", "0x10a402b7", "0x05370132"];
    const output = (await run(filter, "framecrc")).toString();
    assert.ok(output.includes(`#tb 0: 1/${rate}\n`), output);
    const packets = output.split("\n").filter(line => line && !line.startsWith("#"))
      .map(line => line.split(",").map(field => field.trim()));
    assert.deepEqual(packets, timestamps.map((pts, i) => {
      const duration = Math.min(size, samples.length - i * size);
      return ["0", String(pts), String(pts), String(duration), String(duration * 2), crc[i]];
    }));
    const pcm = await run(filter, "s16le");
    assert.deepEqual(Array.from({ length: pcm.length / 2 }, (_, i) => pcm.readInt16LE(i * 2)), samples);
  });
}

async function run(filter: string, format: string): Promise<Buffer> {
  const volume = Volume.fromJSON({ "/in": input });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
      "-af", filter, "-f", format, "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.equal(result.exitCode, 0, stderr);
  return volume.readFileSync("/out") as Buffer;
}

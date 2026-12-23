import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { imagePipeFrameEnd } from "./image-pipe.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 returns these RGB bytes unchanged for the recorded 8x8 PAM inputs.
const rasters = Array.from({ length: 3 }, (_, frame) => Buffer.from(
  Array.from({ length: 192 }, (_, sample) => (sample * 47 + frame * 79) & 255)));
const packets = rasters.map(raster => Buffer.concat([
  Buffer.from("P7\nWIDTH 8\nHEIGHT 8\nDEPTH 3\nMAXVAL 255\nTUPLTYPE RGB\nENDHDR\n"), raster
]));

for (const source of ["/in", "pipe:0"]) {
  for (const scenario of [
    { count: 1 }, { count: 3 },
    { count: 3, limits: { maxFrames: 2 }, error: "maxFrames" },
    { count: 1, limits: { maxPixelsPerFrame: 63 }, error: "maxPixelsPerFrame" },
    { count: 1, limits: { maxMemoryBytes: packets[0]!.length + 255 }, error: "maxMemoryBytes" },
    { count: 3, truncated: true, error: "image2pipe" }
  ]) {
    const { count } = scenario;
    it(`handles ${count} explicit PAM frames from ${source}: ${scenario.error ?? "decode"}`, async () => {
      const volume = Volume.fromJSON({ "/in": Buffer.concat(packets.slice(0, count)) });
      let input = volume.readFileSync("/in") as Buffer;
      if (scenario.truncated) {
        input = input.subarray(0, input.length - 1);
        volume.writeFileSync("/in", input);
      }
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand({ limits: scenario.limits }), {
        args: ["-v", "error", "-f", "image2pipe", "-c:v", "pam", "-i", source,
          "-c:v", "rawvideo", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {
          for (let offset = 0; offset < input.length; offset += 13) yield input.subarray(offset, offset + 13);
        })(),
        stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      if (scenario.error) {
        assert.notEqual(result.exitCode, 0);
        assert.ok(stderr.includes(scenario.error), stderr);
        assert.equal(volume.existsSync("/out"), false);
      } else {
        assert.equal(result.exitCode, 0, stderr);
        assert.deepEqual(volume.readFileSync("/out"), Buffer.concat(rasters.slice(0, count)));
      }
    });
  }
}

for (const maximum of [255, 65535]) {
  it(`frames PAM with MAXVAL ${maximum} without scanning its raster or earlier frames`, () => {
    const raster = Buffer.alloc(2 * 3 * (maximum > 255 ? 2 : 1));
    raster.set(Buffer.from("P7\n#\n "));
    const header = `P7\n# dimensions\nWIDTH 2\nHEIGHT 1\nDEPTH 3\nMAXVAL ${maximum}\nTUPLTYPE RGB\nENDHDR\n`;
    const packet = Buffer.concat([Buffer.from(maximum > 255 ? header.split("\n").join("\r\n") : header), raster]);
    const bytes = Buffer.concat([packet, packet]);
    assert.equal(imagePipeFrameEnd(bytes, 0, "pam", new MediaBudgetTracker()), packet.length);
    bytes.fill(0, 0, packet.length);
    assert.equal(imagePipeFrameEnd(bytes, packet.length, "pam", new MediaBudgetTracker()), bytes.length);
    assert.throws(() => imagePipeFrameEnd(packet.subarray(0, packet.length - 1), 0, "pam", new MediaBudgetTracker()), /image2pipe/);
  });
}

for (const header of [
  "P7\nWIDTH 0\nHEIGHT 1\nDEPTH 3\nMAXVAL 255\nENDHDR\n",
  "P7\nWIDTH 9007199254740991\nHEIGHT 2\nDEPTH 3\nMAXVAL 255\nENDHDR\n",
  "P7\nWIDTH 1\nHEIGHT 1\nDEPTH 3\nMAXVAL 65536\nENDHDR\n",
  "P7\nWIDTH 1\nHEIGHT 1\nMAXVAL 255\nENDHDR\n",
  "P7\nWIDTH 1\nHEIGHT 1\nDEPTH 3\nMAXVAL 255\n"
]) {
  it("rejects invalid or incomplete PAM headers", () => {
    assert.throws(() => imagePipeFrameEnd(Buffer.from(header), 0, "pam", new MediaBudgetTracker()), /image2pipe/);
  });
}

it("checks the CPU budget while reading a PAM header", () => {
  assert.throws(() => imagePipeFrameEnd(packets[0]!, 0, "pam", new MediaBudgetTracker({ maxCpuMs: -1 })), /maxCpuMs/);
});

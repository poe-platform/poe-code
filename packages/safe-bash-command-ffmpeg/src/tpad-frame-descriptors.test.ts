import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./tpad-frame-descriptors.json" with { type: "json" };

// FFmpeg 7.0.2: four 16x16 YUV444P frames at 3 fps, recorded twice.
for (const graph of [false, true]) {
  for (const side of ["start", "stop"]) {
    for (const mode of ["add", "clone"]) {
      it(`retains tpad ${side} ${mode} frame storage and descriptors (${graph ? "graph" : "simple"})`, async () => {
        const input = Buffer.from(reference.inputHex, "hex");
        const volume = Volume.fromJSON({ "/in": input });
        let stderr = "";
        const filter = `tpad=${side}=1:${side}_mode=${mode},showinfo`;
        const result = await executeWithVolume(createFfmpegCommand(), {
          args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", "16x16",
            "-framerate", "3", "-i", "/in", ...(graph ? ["-filter_complex", `[0:v]${filter}[v]`, "-map", "[v]"] : ["-vf", filter]),
            "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-bitexact", "-f", "rawvideo", "/out"],
          cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        } as never, volume);
        assert.equal(result.exitCode, 0, stderr);
        const solid = Buffer.concat([Buffer.alloc(256, 16), Buffer.alloc(512, 128)]);
        const padding = mode === "add" ? solid : side === "start" ? input.subarray(0, 768) : input.subarray(-768);
        assert.deepEqual(volume.readFileSync("/out"), Buffer.concat(side === "start" ? [padding, input] : [input, padding]));
        const descriptor = mode === "add" ? reference.solid : side === "start" ? reference.originals[0]! : reference.originals.at(-1)!;
        const frames = stderr.split("\n").filter(line => line.includes("fmt:")).map(line => line.split("fmt:")[1]);
        assert.deepEqual(frames, side === "start" ? [descriptor, ...reference.originals] : [...reference.originals, descriptor]);
        assert.deepEqual(volume.readFileSync("/in"), input);
      });
    }
  }
}

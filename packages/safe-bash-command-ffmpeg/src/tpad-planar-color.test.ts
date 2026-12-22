import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg n7.0.2 drawutils.c: BT.601 limited-range draw colors at full sample depth.
for (const [format, source, red, black] of [
  ["yuv420p", "3980c70e559c", "515151515af0", "101010108080"],
  ["yuv422p", "3980c70e559ce32a", "515151515a5af0f0", "1010101080808080"],
  ["yuv444p", "3980c70e559ce32a71b8ff46", "515151515a5a5a5af0f0f0f0", "101010108080808080808080"],
  ["yuv420p10le", "39008000c7000e0155019c01", "47014701470147016a01c303", "400040004000400002020202"],
  ["yuv444p16le", "39008000c7000e0155019c01e3012a027102b802ff024603",
    "cd51cd51cd51cd518e5a8e5a8e5a8e5af0f0f0f0f0f0f0f0", "101010101010101080808080808080808080808080808080"],
  ["yuv420p16le", "39008000c7000e0155019c01", "cd51cd51cd51cd518e5af0f0", "101010101010101080808080"],
  ["yuv444p10le", "39008000c7000e0155019c01e3012a027102b802ff024603",
    "47014701470147016a016a016a016a01c303c303c303c303", "400040004000400002020202020202020202020202020202"]
] as const) {
  for (const [color, solid] of [["red", red], ["black", black]]) {
    for (const mode of ["start", "stop", "clone"]) {
      it(`draws ${format} ${color} tpad ${mode} samples and preserves source bytes`, async () => {
        const input = Buffer.from(source, "hex");
        const volume = Volume.fromJSON({ "/in": input });
        let stderr = "";
        const filter = mode === "clone" ? "tpad=start=1:stop=1:start_mode=clone:stop_mode=clone"
          : `tpad=${mode}=1:color=${color}`;
        const result = await executeWithVolume(createFfmpegCommand(), {
          args: ["-v", "info", "-f", "rawvideo", "-pixel_format", format, "-video_size", "2x2",
            "-framerate", "7/3", "-i", "/in", "-vf", `${filter},showinfo`,
            "-fps_mode", "passthrough", "-pix_fmt", format, "-bitexact", "-f", "rawvideo", "/out"],
          cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        } as never, volume);
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(volume.readFileSync("/out").toString("hex"),
          mode === "clone" ? source.repeat(3) : mode === "start" ? solid + source : source + solid);
        assert.deepEqual(volume.readFileSync("/in"), input);
        const pts = stderr.split("\n").filter(line => line.includes("pts:")).map(line =>
          Number(line.split("pts:")[1]!.trim().split(" ")[0]));
        assert.deepEqual(pts, mode === "clone" ? [0, 1, 2] : [0, 1]);
      });
    }
  }
}

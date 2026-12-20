import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg outputs: white/black, complementary primaries, low and mixed
// components, then reversed eyes. Fractional luminance truncates without rounding.
const inputs = {
  "rgb24": "ffffff000000ff000000ff00000000ffffff00ffffff00ff0000ff010203113d71fe7f01ffff00040506e395530180fe000000ffffff00ffffff00ffffffff000000ff000000ff00ffff00040506e395530180fe0000ff010203113d71fe7f01",
  "gbrp": "ff0000ff00ffff0000023d7fff059580ff00000000ffffffff037101000653feff00ff0000ff00ff000111feff04e30100ffff00ff0000ffff05958000023d7f00ffffffff000000000653feff03710100ff00ffff00ff00ff04e301000111fe"
} as const;

for (const [pixelFormat, mode, expected, checksums] of [
  ["rgb24", "arch", "ff000000ffff4cffff9500ff1dff000105063595539680fe00ffffff0000b2000069ff00e100ff040203a43d71687f01", [2424638260, 2150238522]],
  ["rgb24", "agmh", "00ff00ff00ff004cffff95ffff1d00040106e335530196feff00ff00ff00ffb20000690000e1ff01040311a471fe6801", [2401504002, 2185496972]],
  ["rgb24", "aybh", "0000ffffff0000ff4cff0095ffff1d040501e39535018096ffff000000ffff00b200ff690000e1010204113da4fe7f68", [2381843141, 2207844821]],
  ["gbrp", "arch", "00ffff00ff05958000ffffff000653feff004c951d013596ff0000ff00023d7fff000000ff03710100ffb269e104a468", [2558266164, 1822165306]],
  ["gbrp", "agmh", "ff004c951d01359600ffffff000653fe00ff00ffff04e30100ffb269e104a468ff000000ff037101ff00ff00000111fe", [2193033986, 2192509324]],
  ["gbrp", "aybh", "00ffff00ff059580ff004c951d01359600ff00ffff04e301ff0000ff00023d7f00ffb269e104a468ff00ff00000111fe", [2319649477, 2073102805]]
] as const) {
  test(`bundled ffmpeg produces exact ${pixelFormat} ${mode} half-color anaglyphs`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      const input = Buffer.from(inputs[pixelFormat], "hex");
      await writeFuseFile(fs, "/in", input);
      for (const format of ["rawvideo", "framecrc"]) {
        let stderr = "";
        const result = await createFfmpegCommand({ limits: {
          maxInputBytes: 4096, maxOutputBytes: 4096, maxFileBytes: 4096
        } }).execute({
          command: "ffmpeg", args: ["-hide_banner", "-nostats", "-v", "error", "-y",
            "-f", "rawvideo", "-pix_fmt", pixelFormat, "-s", "8x2", "-r", "5", "-i", "/in",
            "-vf", `stereo3d=in=sbsl:out=${mode}`, "-fps_mode", "passthrough",
            "-pix_fmt", pixelFormat, "-f", format, "/out"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        const output = Buffer.from(await readFuseFile(fs, "/out"));
        if (format === "rawvideo") {
          assert.equal(output.toString("hex"), expected);
        } else {
          const lines = output.toString().trim().split("\n");
          assert.ok(lines.includes("#dimensions 0: 4x2"), output.toString());
          assert.ok(lines.includes("#tb 0: 1/5"), output.toString());
          assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(Number)),
            checksums.map((checksum, index) => [0, index, index, 1, 24, checksum]));
        }
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      }
    } finally {
      await fs.destroy();
    }
  });
}

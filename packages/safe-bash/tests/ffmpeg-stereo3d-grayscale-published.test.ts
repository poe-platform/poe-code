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
  ["rgb24", "arbg", "ff00000000ff4c00b29500691d00e10100043500a49600680000ffff0000b2004c690095e1001d040001a40035680096", [1503659732, 1545864916]],
  ["rgb24", "argg", "ff000000ff004cb2009569001de10001040035a40096680000ff00ff0000b24c00699500e11d00040100a43500689600", [1571489492, 1592592084]],
  ["rgb24", "arcg", "ff000000ffff4cb2b29569691de1e101040435a4a496686800ffffff0000b24c4c699595e11d1d040101a43535689696", [2364213983, 2210072989]],
  ["rgb24", "agmg", "00ff00ff00ffb24cb2699569e11de1040104a435a4689668ff00ff00ff004cb24c9569951de11d01040135a435966896", [2385316575, 2188970397]],
  ["rgb24", "aybg", "0000ffffff00b2b24c696995e1e11d040401a4a435686896ffff000000ff4c4cb29595691d1de10101043535a4969668", [2406419167, 2167867805]],
  ["gbrp", "arbg", "000000000000000000ffb269e104a468ff004c951d0135960000000000000000ff004c951d01359600ffb269e104a468", [1089078996, 920258260]],
  ["gbrp", "argg", "00ffb269e104a4680000000000000000ff004c951d013596ff004c951d013596000000000000000000ffb269e104a468", [1631717076, 1294075604]],
  ["gbrp", "arcg", "00ffb269e104a46800ffb269e104a468ff004c951d013596ff004c951d013596ff004c951d01359600ffb269e104a468", [2483817183, 1904871837]],
  ["gbrp", "agmg", "ff004c951d01359600ffb269e104a46800ffb269e104a46800ffb269e104a468ff004c951d013596ff004c951d013596", [2146175711, 2242513309]],
  ["gbrp", "aybg", "00ffb269e104a468ff004c951d01359600ffb269e104a468ff004c951d01359600ffb269e104a468ff004c951d013596", [2314996447, 2073692573]]
] as const) {
  test(`bundled ffmpeg produces exact ${pixelFormat} ${mode} grayscale anaglyphs`, async () => {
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

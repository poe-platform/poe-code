import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Extraction copies the original plane samples, including values outside limited-range YUV.
const planes = {
  y: "29558fd72d91038311ad570fd5a98b7b",
  u: "79859fc7fd4193f361dd67ffa5591beb",
  v: "c9b5afb7cdf12363b10d77ef7509ab5b",
  a: "19e5bfa79da1b3d3013d87df45b93bcb"
};
const input = Buffer.from(planes.y + planes.u + planes.v + planes.a, "hex");

for (const complex of [false, true]) {
  it(`bundled ffmpeg preserves YUVA444 samples through ${complex ? "filter_complex" : "vf"} extraction`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", input);
      for (const plane of ["y", "u", "v", "null"] as const) {
        const filter = plane === "null" ? "null" : `extractplanes=${plane}`;
        const errors: Uint8Array[] = [];
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg",
          args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuva444p",
            "-video_size", "4x4", "-framerate", "1", "-i", "/in",
            ...(complex ? ["-filter_complex", `[0:v]${filter}[out]`, "-map", "[out]"] : ["-vf", filter]),
            "-pix_fmt", plane === "null" ? "yuva444p" : "gray", "-bitexact", "-f", "rawvideo", "/out"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(),
          stdout: { async write() {} },
          stderr: { async write(bytes) { errors.push(bytes.slice()); } }
        });
        assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
        assert.equal(Buffer.concat(errors).toString(), "");
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")),
          plane === "null" ? input : Buffer.from(planes[plane], "hex"), plane);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      }
    } finally {
      await fs.destroy();
    }
  });
}

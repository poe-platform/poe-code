import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { before, it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

for (const format of ["rgba", "yuv444p", "yuv420p"]) {
  for (const donorFrames of [0, 1, 4]) {
    it(`freezeframes preserves ${format} samples and timestamps when ${donorFrames} donor frames are unused`, async () => {
      const frameSize = format === "rgba" ? 192 : format === "yuv444p" ? 144 : 72;
      const frames = Array.from({ length: 4 }, (_, frame) => Buffer.from(
        Array.from({ length: frameSize }, (_, sample) => (3 + frame * 29 + sample * 17) % 256)));
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/left", Buffer.concat(frames));
        await writeFuseFile(fs, "/right", Buffer.concat(frames.slice(0, donorFrames).map(frame => frame.map(value => (value + 103) % 256))));
        let diagnostic = "";
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", fs,
          args: ["-v", "error", "-y", ...["/left", "/right"].flatMap(path => [
            "-f", "rawvideo", "-pixel_format", format, "-video_size", "8x6", "-framerate", "4", "-i", path
          ]), "-filter_complex", "[0:v][1:v]freezeframes=first=10:last=12:replace=9[v]",
          "-map", "[v]", "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "framehash", "/out"],
          cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, diagnostic);
        const output = new TextDecoder().decode(await readFuseFile(fs, "/out"));
        assert.ok(output.includes("#tb 0: 1/4\n"), output);
        assert.ok(output.includes("#dimensions 0: 8x6\n"), output);
        assert.deepEqual(output.split("\n").filter(line => line && !line.startsWith("#"))
          .map(line => line.split(",").map(field => field.trim())),
        frames.map((frame, index) => ["0", String(index), String(index), "1", String(frame.length),
          createHash("sha256").update(frame).digest("hex")]));
      } finally { await fs.destroy(); }
    });
  }
}

import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-overlay-evaluation.json" with { type: "json" };

// FFmpeg 5.1.4 WASM recordings: four opaque 8x6 main frames and two
// translucent 4x2 overlays at 4 fps. Frame evaluation moves x=n through
// 1, 2, 3, 4, including after overlay EOF; eval=init freezes n at zero.
const moving = reference.cases.find(entry => entry.position === "x=n")!.output;
for (const { position, output } of [
  ...reference.cases,
  { position: "x=n:eval=frame", output: moving },
  { position: "x=t*4+1", output: moving },
  { position: "x=n+0.75", output: moving },
  { position: "x=n:eof_action=pass", output: moving.slice(0, 2 * 8 * 6 * 4 * 2) + reference.main.slice(2 * 8 * 6 * 4 * 2) },
  { position: "x=n:shortest=1", output: moving.slice(0, 2 * 8 * 6 * 4 * 2) }
]) {
  it(`bundled overlay evaluates ${position} with exact frame bytes`, async () => {
    const fs = createMemoryFuseFileSystem();
    const main = Buffer.from(reference.main, "hex");
    const overlay = Buffer.from(reference.overlay, "hex");
    try {
      await writeFuseFile(fs, "/in", main);
      await writeFuseFile(fs, "/overlay", overlay);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "error", "-y",
          "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", "8x6", "-framerate", "4", "-i", "/in",
          "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", "4x2", "-framerate", "4", "-i", "/overlay",
          "-filter_complex", `[0:v][1:v]overlay=format=rgb:${position}[out]`,
          "-map", "[out]", "-vsync", "0", "-pix_fmt", "rgba", "-f", "rawvideo", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(output, "hex"));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), main);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/overlay")), overlay);
    } finally { await fs.destroy(); }
  });
}

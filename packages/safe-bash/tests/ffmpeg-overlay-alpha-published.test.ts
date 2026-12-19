import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-overlay-alpha.json" with { type: "json" };

// FFmpeg 5.1.4 WASM recordings: four opaque 8x6 main frames and two 4x2
// overlays at 4 fps. Foreground RGB is already premultiplied, with alpha
// 64, 128, 192 and 255. Premultiplied mode must not multiply RGB again.
for (const alpha of ["", "straight", "premultiplied"] as const) {
  it(`bundled RGB overlay preserves exact ${alpha || "default straight"} alpha bytes`, async () => {
    const main = Buffer.from(reference.main, "hex");
    const overlay = Buffer.from(reference.overlay, "hex");
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", main);
      await writeFuseFile(fs, "/overlay", overlay);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "error", "-y",
          "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", "8x6", "-framerate", "4", "-i", "/in",
          "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", "4x2", "-framerate", "4", "-i", "/overlay",
          "-filter_complex", `[0:v][1:v]overlay=format=rgb${alpha ? `:alpha=${alpha}` : ""}[out]`,
          "-map", "[out]", "-vsync", "0", "-pix_fmt", "rgba", "-f", "rawvideo", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")),
        Buffer.from(reference[alpha || "straight"], "hex"));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), main);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/overlay")), overlay);
    } finally { await fs.destroy(); }
  });
}

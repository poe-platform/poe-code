import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Within-renderer equivalences also verified with FFmpeg 5.1.4 WASM;
// no cross-renderer glyph rasterization equality is required.
for (const font of ["DejaVuSans", "DejaVuSansMono"]) {
  test(`bundled drawtext evaluates fontsize expressions per frame with ${font}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const frameBytes = 64 * 64 * 3;
    const input = new Uint8Array(3 * frameBytes);
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/font.ttf", readFileSync(new URL(`./fixtures/subtitle-fonts/${font}.ttf`, import.meta.url)));

    const render = async (fontsize: string) => {
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-hide_banner", "-nostats", "-v", "error", "-y", "-f", "rawvideo",
          "-pix_fmt", "rgb24", "-s", "64x64", "-r", "2", "-i", "/in", "-vf",
          `drawtext=fontfile=/font.ttf:text=HI:fontcolor=white:fontsize=${fontsize}:x=8:y=8`,
          "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = await readFuseFile(fs, "/out");
      assert.equal(output.length, input.length, "keep three 64x64 RGB24 frames");
      assert.ok(output.some(value => value > 0), "render visible text");
      return output;
    };

    const literals = [];
    for (const size of [8, 16, 24]) {
      const output = await render(String(size));
      const first = output.subarray(0, frameBytes);
      assert.deepEqual(output.subarray(frameBytes, 2 * frameBytes), first);
      assert.deepEqual(output.subarray(2 * frameBytes), first);
      literals.push(output);
    }
    assert.deepEqual(await render("8+8"), literals[1]);
    assert.deepEqual(await render("h/8"), literals[0]);

    const dynamic = await render("8+8*n");
    for (let frame = 0; frame < literals.length; frame++) {
      assert.deepEqual(dynamic.subarray(frame * frameBytes, (frame + 1) * frameBytes),
        literals[frame]!.subarray(0, frameBytes));
    }
    assert.notDeepEqual(literals[0], literals[1]);
    assert.notDeepEqual(literals[1], literals[2]);
    assert.deepEqual(await readFuseFile(fs, "/in"), input);
  });
}

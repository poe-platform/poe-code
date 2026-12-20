import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg negotiates RGBA before unchanged colored alpha-fade frames", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = Buffer.alloc(6 * 8 * 8 * 4);
  for (let frame = 0; frame < 6; frame++) {
    for (let plane = 0; plane < 4; plane++) {
      for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 8; x++) {
          input[frame * 256 + plane * 64 + y * 8 + x] = (7 * x + 11 * y + 19 * frame + 47 * plane) % 256;
        }
      }
    }
  }
  const fade = "fade=t=out:s=1:n=2:alpha=1:color=";
  // Complete six-frame output hashes recorded with native FFmpeg 7.0.2.
  const outputs: Buffer[] = [];
  try {
    await writeFuseFile(fs, "/in", input);
    for (const [graph, expected] of [
      [fade + "red", "3ce0f926e31c572cff5c8840bdea8b706a918d8cada964e7ba44248cab0baa24"],
      ["format=rgba," + fade + "red", "3ce0f926e31c572cff5c8840bdea8b706a918d8cada964e7ba44248cab0baa24"],
      ["format=rgba", "e20b23f15e341d23c8ae5eab1762c883b64a4271af2da58d05c5e68f15b2444c"],
      [fade + "black", "a8dcf0d7eb691ea815987c3f098a6d1d73d9b7522729f062236709006c85ea37"]
    ] as const) {
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuva444p",
          "-video_size", "8x8", "-framerate", "4", "-i", "/in", "-vf", graph,
          "-fps_mode", "passthrough", "-pix_fmt", "yuva444p", "-bitexact", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, input.length);
      assert.equal(createHash("sha256").update(output).digest("hex"), expected, graph);
      outputs.push(output);
    }
    assert.deepEqual(outputs[0], outputs[1], "implicit and explicit RGBA negotiation agree on every frame");
    assert.deepEqual(outputs[0]!.subarray(0, 512), outputs[2]!.subarray(0, 512), "pre-start and full-factor frames are converted");
    assert.deepEqual(outputs[3]!.subarray(0, 512), input.subarray(0, 512), "black alpha fade retains unchanged YUVA frames");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  } finally { await fs.destroy(); }
});

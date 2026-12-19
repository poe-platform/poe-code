import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

it("defaults each drawtext coordinate to zero", async () => {
  const outputs = new Map<string, Buffer>();
  for (const position of ["", ":x=0:y=0", ":x=4:y=4", ":x=4", ":x=4:y=0", ":y=4", ":x=0:y=4"]) {
    const volume = Volume.fromJSON({ "/in": Buffer.alloc(128 * 32 * 3, 128) });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg",
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "128x32",
        "-i", "/in", "-vf", `drawtext=fontsize=12:text=A${position}`, "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out") as Buffer;
    assert.equal(output.length, 128 * 32 * 3);
    assert.ok(output.some(value => value < 128), "glyphs darken the gray frame");
    outputs.set(position, output);
  }
  assert.ok(outputs.get("")!.equals(outputs.get(":x=0:y=0")!), "omitted coordinates must match the origin");
  assert.ok(!outputs.get("")!.equals(outputs.get(":x=4:y=4")!), "omitted coordinates must differ from the old inset");
  assert.ok(outputs.get(":x=4")!.equals(outputs.get(":x=4:y=0")!), "omitted y must default to zero");
  assert.ok(outputs.get(":y=4")!.equals(outputs.get(":x=0:y=4")!), "omitted x must default to zero");
  assert.ok(!outputs.get(":x=4")!.equals(outputs.get(":x=4:y=4")!), "y must affect placement independently");
  assert.ok(!outputs.get(":y=4")!.equals(outputs.get(":x=4:y=4")!), "x must affect placement independently");
});

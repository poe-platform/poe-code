import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

it("renders drawtext expansion=none literally while preserving normal expansion", async () => {
  const outputs: Buffer[] = [];
  for (const text of ["%{n}:expansion=none", "0", "%{n}", "%{n}:expansion=normal"]) {
    const volume = Volume.fromJSON({ "/in": Buffer.alloc(128 * 32 * 3, 128) });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg",
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "128x32",
        "-i", "/in", "-vf", `drawtext=fontsize=12:text=${text}`,
        "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out") as Buffer;
    assert.equal(output.length, 128 * 32 * 3);
    assert.ok(output.some(byte => byte !== 128), "drawtext must change the input pixels");
    outputs.push(output);
  }
  assert.ok(!outputs[0]!.equals(outputs[1]!), "literal %{n} must differ from literal 0");
  assert.ok(outputs[2]!.equals(outputs[1]!), "default expansion must render frame number 0");
  assert.ok(outputs[3]!.equals(outputs[1]!), "normal expansion must render frame number 0");
});

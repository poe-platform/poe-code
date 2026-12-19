import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

it("defaults drawtext box color to white", async () => {
  const outputs: Buffer[] = [];
  for (const color of ["", ":boxcolor=white", ":boxcolor=black"]) {
    const volume = Volume.fromJSON({ "/in": Buffer.alloc(128 * 32 * 3, 128) });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg",
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "128x32",
        "-i", "/in", "-vf", `drawtext=fontsize=12:text=A:box=1:fontcolor=red${color}`, "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out") as Buffer;
    assert.equal(output.length, 128 * 32 * 3);
    outputs.push(output);
  }
  const [defaultColor, white, black] = outputs;
  assert.ok(white!.some((value, index) => index % 3 === 1 && value === 255), "white box lightens the gray frame");
  assert.ok(defaultColor!.equals(white!), "omitted boxcolor must match explicit white");
  assert.ok(!defaultColor!.equals(black!), "omitted boxcolor must differ from explicit black");
});

import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixtures from "./fixtures/boxblur-yuv.json" with { type: "json" };

// Four frames at 4 fps, recorded with FFmpeg 5.1.4 WASM.
for (const fixture of fixtures) {
  it(`matches all native plane bytes for ${fixture.name}`, async () => {
    const input = Buffer.from(fixture.inputHex, "hex");
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: fixture.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(volume.readFileSync("/out"), Buffer.from(fixture.expectedHex, "hex"));
    assert.deepEqual(volume.readFileSync("/in"), input);
  });
}

it("applies selected YUVA420P planes through the command", async () => {
  const luma = Buffer.from(fixtures[0]!.inputHex, "hex").subarray(0, 64);
  const blurred = Buffer.from(fixtures[0]!.expectedHex, "hex").subarray(0, 64);
  const chroma = Buffer.alloc(16); chroma[0] = 90;
  const input = Buffer.concat([luma, chroma, chroma, luma]);
  const volume = Volume.fromJSON({ "/in": input });
  const args = [...fixtures[0]!.args];
  args[args.indexOf("-pixel_format") + 1] = "yuva420p";
  args[args.indexOf("-pix_fmt") + 1] = "yuva420p";
  args[args.indexOf("-vf") + 1] = "boxblur=lr=1:lp=1:cp=0:ap=0";
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(volume.readFileSync("/out"), Buffer.concat([blurred, chroma, chroma, luma]));
  assert.deepEqual(volume.readFileSync("/in"), input);
});

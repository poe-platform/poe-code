import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const recorded = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/tinterlace-field-order.json.gz", import.meta.url))).toString()) as {
  inputHex: string;
  sha256: string;
  bytes: number;
  frames: { pts: string; duration: string; i: string }[];
};

async function run(limits = {}, signal = new AbortController().signal) {
  const volume = Volume.fromJSON({ "/in": Buffer.from(recorded.inputHex, "hex") });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits }), {
    command: "ffmpeg",
    args: ["-hide_banner", "-v", "info", "-f", "rawvideo", "-pixel_format", "yuv444p",
      "-video_size", "16x16", "-framerate", "6", "-i", "/in", "-vf",
      "setfield=tff,tinterlace=mode=interlacex2,showinfo", "-fps_mode", "passthrough",
      "-pix_fmt", "yuv444p", "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume).catch((error: unknown) => ({ error }));
  return { ...result, stderr, volume };
}

it("matches recorded interlacex2 field dominance, pixels, frame count and duration", async () => {
  const result = await run();
  if ("error" in result) throw result.error;
  assert.equal(result.exitCode, 0, result.stderr);
  const bytes = result.volume.readFileSync("/out") as Buffer;
  assert.equal(bytes.length, recorded.bytes);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), recorded.sha256);
  assert.ok(result.stderr.includes("time_base: 1/12"), result.stderr);
  const frames = result.stderr.split("\n").filter(line => line.includes(" pts:")).map(line => ({
    pts: line.split(" pts:")[1]!.split(" ")[0],
    duration: line.split(" duration:")[1]!.split(" ")[0],
    i: line.split(" i:")[1]!.split(" ")[0]
  }));
  assert.deepEqual(frames, recorded.frames);
});

for (const limits of [{ maxMemoryBytes: 1 }, { maxCpuMs: -1 }]) {
  it(`refuses interlacex2 ${Object.keys(limits)[0]} exhaustion before creating output`, async () => {
    const result = await run(limits);
    if ("error" in result) assert.ok(String(result.error).includes(Object.keys(limits)[0]!));
    else {
      assert.notEqual(result.exitCode, 0);
      assert.ok(result.stderr.includes(Object.keys(limits)[0]!), result.stderr);
    }
    assert.equal(result.volume.existsSync("/out"), false);
  });
}

it("cancels interlacex2 before creating output", async () => {
  const signal = AbortSignal.abort();
  const result = await run({}, signal);
  assert.ok("error" in result);
  assert.equal(result.error, signal.reason);
  assert.equal(result.volume.existsSync("/out"), false);
});

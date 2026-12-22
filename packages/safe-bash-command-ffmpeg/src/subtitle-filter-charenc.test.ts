import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import type { CommandContext } from "safe-bash-contracts/command";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

async function render(width: number, height: number, text: Buffer, charset?: string,
  context: Partial<CommandContext> = {}) {
  const input = Buffer.alloc(width * height * 4 * 3);
  for (let i = 3; i < input.length; i += 4) input[i] = 64;
  const volume = Volume.fromJSON({
    "/in": input,
    "/captions.srt": Buffer.concat([Buffer.from("1\n00:00:01,000 --> 00:00:02,000\n"), text, Buffer.from("\n\n")])
  });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: {
    maxCpuMs: 3000, maxMemoryBytes: 16 * 1024 * 1024, maxFrames: 16,
    maxInputBytes: 1024 * 1024, maxOutputBytes: 1024 * 1024
  } }), {
    command: "ffmpeg",
    args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", `${width}x${height}`,
      "-framerate", "1", "-i", "/in", "-vf", `subtitles=filename=/captions.srt${charset ? `:charenc=${charset}` : ""}`,
      "-fps_mode", "passthrough", "-pix_fmt", "rgba", "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    ...context
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  const output = volume.readFileSync("/out") as Buffer;
  const frameBytes = width * height * 4;
  assert.equal(output.length, input.length);
  assert.deepEqual(output.subarray(0, frameBytes), input.subarray(0, frameBytes));
  assert.notDeepEqual(output.subarray(frameBytes, frameBytes * 2), input.subarray(frameBytes, frameBytes * 2));
  assert.deepEqual(output.subarray(frameBytes * 2), input.subarray(frameBytes * 2));
  for (let i = 3; i < output.length; i += 4) assert.equal(output[i], 64);
  return output;
}

// Recorded UTF-8 burn-in results; Latin-1 must render the same Unicode text.
for (const [hex, text, sha256] of [
  ["41c3a942", "AÃ©B", "dbead9d59f130389e11a17f520d2385ab19d49ae7f89b1617bd8c79f7efc4b0f"],
  ["58df58", "XßX", "77ea08772d108a258460c1a17310549df6ce8cd0dcf961e64b77eaf61c590fba"]
] as const) {
  for (const [width, height] of [[120, 72], [160, 96]] as const) {
    it(`subtitles charenc ISO-8859-1 renders ${hex} as ${text} at ${width}x${height}`, async () => {
      const utf8 = await render(width, height, Buffer.from(text), "UTF-8");
      if (width === 120) assert.equal(createHash("sha256").update(utf8).digest("hex"), sha256);
      const latin1 = await render(width, height, Buffer.from(hex, "hex"), "ISO-8859-1");
      assert.ok(latin1.equals(utf8), "Latin-1 burn-in must match equivalent UTF-8");
    });
  }
}

it("subtitles without charenc continues to interpret C3 A9 as UTF-8 é", async () => {
  const output = await render(120, 72, Buffer.from("41c3a942", "hex"));
  assert.equal(createHash("sha256").update(output).digest("hex"),
    "cb2ebdb066fb1786379ec49fcab54e3f7e97ae9bb9884037e5eadfd353429991");
});

it("accounts for decoded Latin-1 cues in the caller memory budget", async () => {
  const reason = new Error("subtitle memory exhausted");
  let live = 0;
  await assert.rejects(render(120, 72, Buffer.alloc(65536, 0xc3), "ISO-8859-1", {
    memoryBudget: { reserve(bytes) {
      if (live + bytes > 256 * 1024) throw reason;
      live += bytes;
      return () => { live -= bytes; };
    } }
  }), error => error === reason);
  assert.equal(live, 0);
});

for (const cancel of [false, true]) {
  it(`stops long Latin-1 cues on caller ${cancel ? "cancellation" : "CPU exhaustion"}`, async () => {
    const controller = new AbortController();
    const reason = new Error("stop subtitle work");
    let checks = 0;
    await assert.rejects(render(120, 72, Buffer.alloc(65536, 0xc3), "ISO-8859-1", {
      signal: controller.signal,
      checkBudget() {
        if (++checks !== 16) return;
        if (cancel) controller.abort(reason);
        else throw reason;
      }
    }), error => error === reason);
    assert.equal(checks, 16);
  });
}

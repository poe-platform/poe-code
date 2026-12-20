import assert from "node:assert/strict";
import { it } from "node:test";
import type { CommandContext } from "safe-bash-contracts/command";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

async function render(options: string, context: Partial<CommandContext> = {}) {
  const volume = Volume.fromJSON({ "/in": Buffer.alloc(64 * 32 * 3) });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg",
    args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "64x32",
      "-framerate", "2", "-i", "/in", "-vf",
      `drawtext=text=HI:fontsize=8:x=8:y=8:fontcolor=white@0:box=1:boxcolor=red:boxborderw=0${options}`,
      "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    ...context
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  return volume.readFileSync("/out") as Buffer;
}

it("paints explicit box dimensions with transparent glyphs and independent zero defaults", async () => {
  for (const [options, width, height, padding] of [
    [":boxw=20:boxh=10", 20, 10, 0],
    [":boxw=30:boxh=12", 30, 12, 0],
    ["", 12, 8, 0],
    [":boxw=0:boxh=0", 12, 8, 0],
    [":boxw=20:boxh=0", 20, 8, 0],
    [":boxw=0:boxh=10", 12, 10, 0],
    [":boxw=3:boxh=2", 3, 2, 0],
    [":boxw=20:boxh=10:boxborderw=2", 20, 10, 2],
    [":boxw=2147483647:boxh=2147483647", 2147483647, 2147483647, 0]
  ] as const) {
    const expected = Buffer.alloc(64 * 32 * 3);
    for (let y = 8 - padding; y < Math.min(32, 8 + height + padding); y++) {
      for (let x = 8 - padding; x < Math.min(64, 8 + width + padding); x++) {
        expected[(y * 64 + x) * 3] = 255;
      }
    }
    assert.deepEqual(await render(options), expected, options);
  }
  assert.deepEqual(await render(":boxw=20:boxh=10:box=0"), Buffer.alloc(64 * 32 * 3));
});

it("keeps large box dimensions bounded by the frame and checks cancellation", async () => {
  const reservations: number[][] = [];
  const counts: number[] = [];
  for (const options of ["", ":boxw=2147483647:boxh=2147483647"]) {
    const reserved: number[] = [];
    let live = 0;
    let checks = 0;
    await render(options, {
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved.push(bytes);
        live += bytes;
        return () => { live -= bytes; };
      } }
    });
    assert.equal(live, 0);
    reservations.push(reserved);
    counts.push(checks);
  }
  assert.deepEqual(reservations[1], reservations[0]);
  assert.ok(counts[1]! > counts[0]!);
  const controller = new AbortController();
  const reason = new Error("cancelled box rendering");
  let checks = 0;
  await assert.rejects(render(":boxw=2147483647:boxh=2147483647", {
    signal: controller.signal,
    checkBudget() { if (++checks === counts[0]!) controller.abort(reason); }
  }), error => error === reason);
});

it("rejects box dimensions outside the nonnegative integer range", async () => {
  for (const option of ["boxw", "boxh"]) {
    for (const value of ["-1", "1.5", "2147483648", "NaN", "Infinity"]) {
      await assert.rejects(render(`:${option}=${value}`), error =>
        error instanceof Error && error.message.includes(option));
    }
  }
});

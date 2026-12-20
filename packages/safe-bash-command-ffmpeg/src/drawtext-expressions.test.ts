import assert from "node:assert/strict";
import { it } from "node:test";
import type { CommandContext } from "safe-bash-contracts/command";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

async function render(options: string, prefix = "", context: Partial<CommandContext> = {}) {
  const volume = Volume.fromJSON({ "/in": Buffer.alloc(3 * 64 * 64 * 3) });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: {
    maxCpuMs: 1000, maxMemoryBytes: 1048576, maxFrames: 16,
    maxPixelsPerFrame: 4096, maxInputBytes: 65536,
    maxOutputBytes: 65536, maxDurationSeconds: 4
  } }), {
    command: "ffmpeg",
    args: ["-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "64x64", "-r", "2",
      "-i", "/in", "-vf", `${prefix}drawtext=text=HI:fontcolor=white:fontsize=8:x=8:y=8:${options}`,
      "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    ...context
  }, volume);
  return { result, stderr, volume };
}

async function frames(options: string, prefix = "") {
  const { result, stderr, volume } = await render(options, prefix);
  assert.equal(result.exitCode, 0, stderr);
  const output = volume.readFileSync("/out") as Buffer;
  assert.equal(output.length, 3 * 64 * 64 * 3, "frame dimensions and count are unchanged");
  assert.ok(output.some(byte => byte !== 0), "text must be visible");
  return [0, 1, 2].map(index => output.subarray(index * 64 * 64 * 3, (index + 1) * 64 * 64 * 3));
}

for (const option of ["x", "y", "fontsize"]) {
  it(`evaluates drawtext ${option} arithmetic and frame variables`, async () => {
    const literals = await Promise.all([8, 16, 24].map(value => frames(`${option}=${value}`)));
    for (const literal of literals) {
      assert.ok(literal.every(frame => frame.equals(literal[0]!)), "literal text remains static");
    }
    assert.ok(!literals[0]![0]!.equals(literals[1]![0]!));
    const arithmetic = await frames(`${option}=8+8`);
    assert.ok(arithmetic.every(frame => frame.equals(literals[1]![0]!)));
    for (const expression of ["8+8*n", "8+16*t", "'min(8+8*n,24)'"]) {
      const animated = await frames(`${option}=${expression}`);
      assert.ok(animated.every((frame, index) => frame.equals(literals[index]![0]!)), expression);
    }
  });
}

it("uses current timestamps and start_number for drawtext positions", async () => {
  const expected = await frames("x=24");
  const byNumber = await frames("start_number=2:x=8+8*n");
  const byTime = await frames("x=8+16*t", "setpts=PTS+1/TB,");
  assert.ok(byNumber[0]!.equals(expected[0]!));
  assert.ok(byTime.every((frame, index) => frame.equals(byNumber[index]!)));
});

it("positions drawtext using frame and current text dimensions", async () => {
  for (const [expression, literal] of [
    ["x=(w-text_w)/2+4:y=(h-text_h)/2+4", "x=30:y=32"],
    ["x=(main_w-tw)/2:y=(main_h-th)/2", "x=26:y=28"],
    ["x=w-text_w-4:y=h-text_h-4:fontsize=16", "x=36:y=44:fontsize=16"],
    ["x=8+8/3:y=8+8/3", "x=10:y=10"]
  ]) {
    const actual = await frames(expression!);
    const expected = await frames(literal!);
    assert.ok(actual.every((frame, index) => frame.equals(expected[index]!)), expression);
  }
});

it("updates text dimensions after evaluating each frame's font size", async () => {
  const animated = await frames("fontsize=8+8*n:x=w-text_w:y=h-text_h");
  for (let index = 0; index < 3; index++) {
    const expected = await frames(`fontsize=${8 + 8 * index}:x=${64 - 12 * (index + 1)}:y=${64 - 8 * (index + 1)}`);
    assert.ok(animated[index]!.equals(expected[0]!));
  }
});

it("checks the caller budget and cancellation during position expression evaluation", async () => {
  const expression = `x=8${"+0".repeat(8192)}`;
  const counts: number[] = [];
  for (const options of ["x=8", expression]) {
    let checks = 0;
    const { result, stderr } = await render(options, "", { checkBudget() { checks++; } });
    assert.equal(result.exitCode, 0, stderr);
    counts.push(checks);
  }
  assert.ok(counts[1]! > counts[0]! + 12, "expression work must add budget checkpoints");
  const stop = Math.floor((counts[0]! + counts[1]!) / 2);
  for (const cancel of [false, true]) {
    const controller = new AbortController();
    const reason = new Error(cancel ? "cancelled expression" : "expression budget exhausted");
    let checks = 0;
    await assert.rejects(render(expression, "", {
      signal: controller.signal,
      checkBudget() {
        if (++checks !== stop) return;
        if (cancel) controller.abort(reason);
        else throw reason;
      }
    }), error => error === reason);
    assert.equal(checks, stop);
  }
});

for (const option of ["x", "y", "fontsize"]) {
  it(`rejects invalid drawtext ${option} expressions`, async () => {
    const { result, stderr, volume } = await render(`${option}=8+missing`);
    assert.equal(result.exitCode, 1);
    assert.ok(stderr.includes(`drawtext ${option}`), stderr);
    assert.ok(!volume.existsSync("/out"));
  });
}

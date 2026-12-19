import assert from "node:assert/strict";
import { it } from "node:test";
import type { CommandContext } from "safe-bash-contracts/command";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

async function render(options: string, context: Partial<CommandContext> = {}) {
  const volume = Volume.fromJSON({ "/in": Buffer.alloc(128 * 32 * 3, 128) });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg",
    args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "128x32",
      "-i", "/in", "-vf", `drawtext=fontsize=12:text=A${options}`,
      "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    ...context
  }, volume);
  return { result, stderr, volume };
}

it("draws a red glyph border while preserving default and zero-width text", async () => {
  const outputs: Buffer[] = [];
  const reservations: number[][] = [];
  for (const options of ["", ":borderw=0:bordercolor=red", ":borderw=2:bordercolor=red", ":borderw=2:bordercolor=red@0.5"]) {
    const reserved: number[] = [];
    let live = 0;
    const { result, stderr, volume } = await render(options, { memoryBudget: { reserve(bytes) {
      reserved.push(bytes);
      live += bytes;
      return () => { live -= bytes; };
    } } });
    assert.equal(live, 0);
    reservations.push(reserved);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out") as Buffer;
    assert.equal(output.length, 128 * 32 * 3);
    outputs.push(output);
  }
  const [plain, zero, bordered, translucent] = outputs as [Buffer, Buffer, Buffer, Buffer];
  assert.deepEqual(zero, plain);
  for (const reserved of reservations) assert.deepEqual(reserved, reservations[0], "outlines need no additional frame allocation");
  let borderPixels = 0;
  let glyphPixels = 0;
  for (let offset = 0; offset < plain.length; offset += 3) {
    if (plain[offset] === 0) {
      glyphPixels++;
      assert.deepEqual(bordered.subarray(offset, offset + 3), plain.subarray(offset, offset + 3));
    } else if (bordered[offset] === 255) {
      borderPixels++;
      assert.deepEqual([...plain.subarray(offset, offset + 3)], [128, 128, 128]);
      assert.deepEqual([...bordered.subarray(offset, offset + 3)], [255, 0, 0]);
      assert.deepEqual([...translucent.subarray(offset, offset + 3)], [191, 64, 64]);
    }
  }
  assert.ok(glyphPixels > 0);
  assert.ok(borderPixels > 0, "red outline must extend outside the glyph");
  assert.deepEqual([...bordered.subarray(-3)], [128, 128, 128], "distant pixels stay unchanged");
});

for (const width of ["-1", "2147483648", "NaN"]) {
  it(`rejects invalid drawtext borderw=${width}`, async () => {
    const { result, stderr, volume } = await render(`:borderw=${width}`);
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes("borderw"), stderr);
    assert.ok(!volume.existsSync("/out"));
  });
}

it("clips the largest accepted border to the frame", async () => {
  const { result, stderr, volume } = await render(":borderw=2147483647:bordercolor=red");
  assert.equal(result.exitCode, 0, stderr);
  const output = volume.readFileSync("/out") as Buffer;
  assert.equal(output.length, 128 * 32 * 3);
  assert.deepEqual([...output.subarray(-3)], [255, 0, 0]);
});

it("checks the caller budget and cancellation during border rendering", async () => {
  const counts: number[] = [];
  for (const border of [0, 32]) {
    let checks = 0;
    const { result, stderr } = await render(`:borderw=${border}`, { checkBudget() { checks++; } });
    assert.equal(result.exitCode, 0, stderr);
    counts.push(checks);
  }
  assert.ok(counts[1]! > counts[0]! + 2, "outline work must add budget checkpoints");
  const stop = Math.floor((counts[0]! + counts[1]!) / 2);
  for (const cancel of [false, true]) {
    const controller = new AbortController();
    const reason = new Error(cancel ? "cancelled outline" : "outline budget exhausted");
    let checks = 0;
    await assert.rejects(render(":borderw=32", {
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

it("multiplies border opacity by drawtext alpha", async () => {
  const faded = await render(":borderw=2:bordercolor=red:fontcolor=black:alpha=0.5");
  const colors = await render(":borderw=2:bordercolor=red@0.5:fontcolor=black@0.5");
  assert.equal(faded.result.exitCode, 0, faded.stderr);
  assert.equal(colors.result.exitCode, 0, colors.stderr);
  assert.deepEqual(faded.volume.readFileSync("/out"), colors.volume.readFileSync("/out"));
});

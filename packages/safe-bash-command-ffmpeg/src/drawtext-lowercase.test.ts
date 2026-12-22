import assert from "node:assert/strict";
import { it } from "node:test";
import type { CommandContext } from "safe-bash-contracts/command";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

async function render(text: string, options = "", context: Partial<CommandContext> = {}) {
  const volume = Volume.fromJSON({ "/in": Buffer.alloc(160 * 48 * 3) });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg",
    args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "160x48",
      "-i", "/in", "-vf", `drawtext=text='${text}':fontsize=8:fontcolor=white:x=2:y=2${options}`,
      "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    ...context
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  const output = volume.readFileSync("/out") as Buffer;
  assert.equal(output.length, 160 * 48 * 3);
  return output;
}

function glyph(output: Buffer, column: number, line = 0) {
  return Array.from({ length: 7 }, (_, y) => Array.from({ length: 5 }, (_, x) =>
    output[((2 + line * 8 + y) * 160 + 2 + column * 6 + x) * 3] ? "#" : ".").join(""));
}

it("preserves Hello literals with recognizable lowercase e, l and o", async () => {
  const mixed = await render("Hello");
  const upper = await render("HELLO");
  assert.ok(!mixed.equals(upper), "Hello must not render as HELLO");
  assert.deepEqual(glyph(mixed, 0), glyph(upper, 0), "uppercase H stays unchanged");
  assert.deepEqual(glyph(mixed, 1), [".....", ".....", ".###.", "#...#", "#####", "#....", ".###."]);
  assert.deepEqual(glyph(mixed, 2), [".##..", "..#..", "..#..", "..#..", "..#..", "..#..", ".###."]);
  assert.deepEqual(glyph(mixed, 3), glyph(mixed, 2));
  assert.deepEqual(glyph(mixed, 4), [".....", ".....", ".###.", "#...#", "#...#", "#...#", ".###."]);
});

it("renders every lowercase letter distinctly from uppercase and the missing glyph", async () => {
  const lower = "abcdefghijklmnopqrstuvwxyz";
  const output = await render(`${lower}\n${lower.toUpperCase()}\n?`);
  for (let column = 0; column < lower.length; column++) {
    assert.notDeepEqual(glyph(output, column), glyph(output, column, 1), lower[column]);
    assert.notDeepEqual(glyph(output, column), glyph(output, 0, 2), lower[column]);
  }
});

it("outlines the lowercase glyph instead of its uppercase counterpart", async () => {
  const output = await render("e", ":borderw=1:bordercolor=red");
  const pixel = (x: number, y: number) => [...output.subarray((y * 160 + x) * 3, (y * 160 + x) * 3 + 3)];
  assert.deepEqual(pixel(3, 2), [0, 0, 0], "no outline above the lowercase x-height");
  assert.deepEqual(pixel(3, 3), [255, 0, 0], "outline follows the lowercase top edge");
  assert.deepEqual(pixel(3, 4), [255, 255, 255], "glyph covers the outline");
});

it("keeps lowercase rasterization within existing memory and caller budgets", async () => {
  const reservations: number[][] = [];
  const checks: number[] = [];
  for (const text of ["Hello", "Hello".repeat(80)]) {
    let live = 0;
    let count = 0;
    const reserved: number[] = [];
    await render(text, "", {
      memoryBudget: { reserve(bytes) {
        live += bytes;
        reserved.push(bytes);
        return () => { live -= bytes; };
      } },
      checkBudget() { count++; }
    });
    assert.equal(live, 0, "all reservations must be released");
    reservations.push(reserved);
    checks.push(count);
  }
  assert.deepEqual(reservations[1], reservations[0], "glyph storage must not grow with text length");
  assert.ok(checks[1]! > checks[0]! + 2, "raster work must check the caller budget");
  const reason = new Error("lowercase raster budget exhausted");
  let count = 0;
  await assert.rejects(render("Hello".repeat(80), "", {
    checkBudget() { if (++count === checks[0]! + 2) throw reason; }
  }), error => error === reason);
});

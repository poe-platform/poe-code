import assert from "node:assert/strict";
import { it } from "node:test";
import type { CommandContext } from "safe-bash-contracts/command";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

async function render(options: string, context: Partial<CommandContext> = {}) {
  const volume = Volume.fromJSON({ "/in": Buffer.alloc(64 * 48 * 3) });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg",
    args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "64x48",
      "-i", "/in", "-vf", `drawtext=fontsize=12:text=I:x=12:y=12:fontcolor=white:box=1:boxcolor=red${options}`,
      "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    ...context
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  const output = volume.readFileSync("/out") as Buffer;
  assert.equal(output.length, 64 * 48 * 3);
  return output;
}

it("expands the box by pixel padding without moving text or allocating another frame", async () => {
  const baseline = await render("");
  assert.deepEqual(await render(":boxborderw=0"), baseline);
  const reservations: number[][] = [];
  for (const [width, [top, right, bottom, left]] of [
    ["0", [0, 0, 0, 0]], ["5", [5, 5, 5, 5]], ["2|5", [2, 5, 2, 5]],
    ["2|5|3", [2, 5, 3, 5]], ["2|5|3|1", [2, 5, 3, 1]],
    ["-1", [-1, -1, -1, -1]], ["2147483647", [2147483647, 2147483647, 2147483647, 2147483647]]
  ] as const) {
    const reserved: number[] = [];
    let live = 0;
    const output = await render(`:boxborderw=${width}`, { memoryBudget: { reserve(bytes) {
      reserved.push(bytes);
      live += bytes;
      return () => { live -= bytes; };
    } } });
    assert.equal(live, 0);
    reservations.push(reserved);
    for (let y = 0; y < 48; y++) {
      for (let x = 0; x < 64; x++) {
        const offset = (y * 64 + x) * 3;
        const glyph = baseline[offset + 1] === 255;
        // The built-in font's single-character text rectangle is 12 by 16 pixels.
        const box = x >= 12 - left && x < 24 + right && y >= 12 - top && y < 28 + bottom;
        assert.deepEqual([...output.subarray(offset, offset + 3)],
          glyph ? [255, 255, 255] : box ? [255, 0, 0] : [0, 0, 0], `${width} at ${x},${y}`);
      }
    }
  }
  for (const reserved of reservations) assert.deepEqual(reserved, reservations[0]);
  assert.deepEqual(await render(":box=0:boxborderw=5"), await render(":box=0"));
});

it("blends padded box pixels using the box color and drawtext alpha", async () => {
  const output = await render(":boxborderw=5:boxcolor=red@0.5:alpha=0.5");
  const offset = (7 * 64 + 7) * 3;
  assert.deepEqual([...output.subarray(offset, offset + 3)], [63, 0, 0]);
  assert.ok((await render(":boxborderw=5:alpha=0")).every(value => value === 0));
});

it("checks CPU budget and cancellation while painting clipped box padding", async () => {
  const counts: number[] = [];
  for (const width of [0, 2147483647]) {
    let checks = 0;
    await render(`:boxborderw=${width}`, { checkBudget() { checks++; } });
    counts.push(checks);
  }
  assert.ok(counts[1]! > counts[0]! + 1, "padded pixels must add budget checks");
  const stop = Math.floor((counts[0]! + counts[1]!) / 2);
  for (const cancel of [false, true]) {
    const controller = new AbortController();
    const reason = new Error(cancel ? "cancelled padding" : "padding budget exhausted");
    let checks = 0;
    await assert.rejects(render(":boxborderw=2147483647", {
      signal: controller.signal,
      checkBudget() {
        if (++checks !== stop) return;
        if (cancel) controller.abort(reason);
        else throw reason;
      }
    }), error => error === reason);
  }
});

it("rejects invalid box padding before rendering", async () => {
  for (const width of ["NaN", "Infinity", "2147483648", "-2147483649", "1.5", "1||2", "1|2|3|4|5"]) {
    await assert.rejects(render(`:boxborderw=${width}`), error =>
      error instanceof Error && error.message.includes("boxborderw must contain"));
  }
});

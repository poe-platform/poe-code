import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

async function render(options: string | undefined, pixelFormat = "rgb24") {
  const input = Buffer.alloc(128 * 32 * (pixelFormat === "rgba" ? 4 : 3), 128);
  const volume = Volume.fromJSON({ "/in": input });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg",
    args: ["-v", "error", "-f", "rawvideo", "-pixel_format", pixelFormat, "-video_size", "128x32",
      "-i", "/in", ...(options === undefined ? [] : ["-vf", `drawtext=fontsize=12:text=A${options}`]),
      "-pix_fmt", pixelFormat, "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  const output = volume.readFileSync("/out") as Buffer;
  assert.equal(output.length, input.length);
  return output;
}

it("applies drawtext alpha without changing the glyph shape", async () => {
  const baseline = await render(undefined);
  const transparent = await render(":alpha=0");
  const half = await render(":alpha=0.5");
  const opaque = await render(":alpha=1");
  assert.ok(transparent.equals(baseline), "zero opacity must preserve the input");
  assert.ok((await render("")).equals(opaque), "omitted alpha must remain opaque");
  assert.ok(opaque.some((value, index) => value < baseline[index]!), "opaque text must be visible");
  for (let index = 0; index < baseline.length; index++) {
    if (opaque[index] === baseline[index]) assert.equal(half[index], baseline[index]);
    else assert.ok(half[index]! > opaque[index]! && half[index]! < baseline[index]!, "half opacity must blend glyph pixels");
  }
});

it("multiplies text and box color opacity and clamps drawtext alpha", async () => {
  const options = ":fontcolor=black@0.5:box=1:boxcolor=white@0.5";
  const baseline = await render(undefined);
  assert.ok((await render(`${options}:alpha=0`)).equals(baseline));
  assert.ok((await render(`${options}:alpha=-1`)).equals(baseline));
  assert.ok((await render(`${options}:alpha=2`)).equals(await render(options)));
  const half = await render(`${options}:alpha=0.5`);
  const quarterColors = await render(":fontcolor=black@0.25:box=1:boxcolor=white@0.25");
  assert.ok(half.equals(quarterColors), "alpha must multiply both color opacities");
  assert.ok(half.some(value => value > 128), "box must remain visible");
  assert.ok(half.some(value => value < 128), "glyph must remain visible");
});

it("leaves transparent frame pixels untouched when drawtext alpha is zero", async () => {
  assert.ok((await render(":alpha=0:box=1", "rgba")).equals(await render(undefined, "rgba")));
});

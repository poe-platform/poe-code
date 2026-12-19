import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

async function render(text: string, options = "", frames = 1) {
  const volume = Volume.fromJSON({ "/in": Buffer.alloc(frames * 192 * 24) });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg",
    args: ["-v", "error", "-f", "rawvideo", "-pix_fmt", "gray", "-s", "192x24",
      "-framerate", "1", "-i", "/in", "-vf",
      `drawtext=text='${text}':fontsize=12:fontcolor=white:x=2:y=2${options}`,
      "-pix_fmt", "gray", "-f", "rawvideo", "/out"],
    cwd: "/", env: { TZ: "America/Los_Angeles" }, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { result, stderr, volume };
}

async function pixels(text: string, options = "", frames = 1) {
  const { result, stderr, volume } = await render(text, options, frames);
  assert.equal(result.exitCode, 0, stderr);
  const output = volume.readFileSync("/out") as Buffer;
  assert.equal(output.length, frames * 192 * 24);
  assert.ok(output.some(byte => byte !== 0), "drawtext must render visible glyphs");
  return output;
}

for (const expansion of ["", ":expansion=normal"]) {
  it(`expands drawtext pts gmtime as a UTC year${expansion || " by default"}`, async () => {
    assert.deepEqual(await pixels("%{pts\\:gmtime\\:0\\:%Y}", expansion), await pixels("1970"));
  });
}

it("formats UTC dates, offsets, escaped percent signs, and frame numbers", async () => {
  for (const [text, expected] of [
    ["%{pts\\:gmtime\\:951782400\\:%F}", "2000-02-29"],
    ["%{pts\\:gmtime\\:-0.25\\:%F}", "1970-01-01"],
    ["%{pts\\:gmtime\\:-1.25\\:%F}", "1969-12-31"],
    ["%{pts\\:gmtime\\:0\\:%%Y} %{n} %{frame_num}", "%Y 0 0"],
    ["%{n}", "0"], ["%{frame_num}", "0"]
  ]) assert.deepEqual(await pixels(text!), await pixels(expected!));
});

it("uses the default UTC format and each frame timestamp", async () => {
  // A small font keeps the whole default timestamp visible in the test frame.
  assert.deepEqual(await pixels("%{pts\\:gmtime}", ":fontsize=6"),
    await pixels("1970-01-01 00\\:00\\:00", ":fontsize=6"));
  const actual = await pixels("%{pts\\:gmtime\\:59\\:%M-%S}", "", 2);
  for (const [frame, literal] of ["00-59", "01-00"].entries()) {
    assert.deepEqual(actual.subarray(frame * 192 * 24, (frame + 1) * 192 * 24), await pixels(literal));
  }
});

it("leaves UTC expansions literal when expansion is disabled", async () => {
  assert.notDeepEqual(await pixels("%{pts\\:gmtime\\:0\\:%Y}", ":expansion=none"), await pixels("1970"));
  await pixels("%{pts\\:gmtime\\:bad\\:%Y}", ":expansion=none");
});

it("rejects invalid UTC offsets and excessive format widths before writing output", async () => {
  for (const text of ["%{pts\\:gmtime\\:bad\\:%Y}", "%{pts\\:gmtime\\:0\\:%999999999Y}"]) {
    const { result, stderr, volume } = await render(text);
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.length > 0);
    assert.equal(volume.existsSync("/out"), false);
  }
});

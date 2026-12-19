import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const fonts = Object.fromEntries(["DejaVuSans", "DejaVuSansMono"].map(name =>
  [`/${name}.ttf`, readFileSync(new URL(`../../safe-bash/tests/fixtures/subtitle-fonts/${name}.ttf`, import.meta.url))]));

async function render(text: string, width = 128, height = 96, alignment = 2, pixelFormat = "rgb24", filter = "ass") {
  const channels = pixelFormat === "rgba" ? 4 : 3;
  const volume = Volume.fromJSON({ ...fonts, "/in": Buffer.alloc(width * height * channels),
    "/captions.ass": `[Script Info]
ScriptType: v4.00+
PlayResX: 128
PlayResY: 96
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,DejaVu Sans,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,${alignment},4,4,4,1
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:00.00,0:00:01.00,Default,,0,0,0,,${text}
` });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "info", "-y", "-f", "rawvideo", "-pixel_format", pixelFormat,
      "-video_size", `${width}x${height}`, "-framerate", "1", "-i", "/in", "-vf",
      `${filter}=filename=/captions.ass:alpha=1:fontsdir=/`, "-frames:v", "1",
      "-fps_mode", "passthrough", "-pix_fmt", pixelFormat, "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.equal(result.exitCode, 0, stderr);
  const pixels = volume.readFileSync("/out") as Buffer;
  assert.equal(pixels.length, width * height * channels);
  const x: number[] = [], y: number[] = [];
  for (let i = 0; i < pixels.length; i += channels) {
    if (!pixels[i] && !pixels[i + 1] && !pixels[i + 2]) continue;
    x.push(i / channels % width);
    y.push(Math.floor(i / channels / width));
  }
  assert.ok(x.length, "caption is visible");
  return { left: Math.min(...x), right: Math.max(...x), top: Math.min(...y), bottom: Math.max(...y) };
}

// FFmpeg 5.1.4/libass: plain x=37..91,y=75..88; pos x=3..57,y=3..16.
// Check placement independently of the built-in bitmap font's glyph shapes.
for (const pixelFormat of ["rgb24", "rgba"]) {
  it(`honors ASS bottom-center position (${pixelFormat})`, async () => {
    const plain = await render("HELLO", 128, 96, 2, pixelFormat);
    const placed = await render("{\\pos(30,20)}HELLO", 128, 96, 2, pixelFormat);
    assert.ok(Math.abs((plain.left + plain.right) / 2 - 64) <= 2);
    assert.ok(plain.top > 70);
    assert.ok(Math.abs((placed.left + placed.right) / 2 - 30) <= 2, JSON.stringify(placed));
    assert.ok(placed.bottom < 20, JSON.stringify(placed));
  });
}

it("scales ASS event coordinates to a different display size", async () => {
  const placed = await render("{\\pos(30,20)}HELLO", 256, 192);
  assert.ok(Math.abs((placed.left + placed.right) / 2 - 60) <= 2, JSON.stringify(placed));
  assert.ok(placed.bottom < 40 && placed.bottom >= 30, JSON.stringify(placed));
});

for (const alignment of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
  it(`uses ASS alignment ${alignment} as the position anchor`, async () => {
    const placed = await render("{\\pos(64,48)}HELLO", 128, 96, alignment);
    const horizontal = (alignment - 1) % 3;
    if (horizontal === 0) assert.equal(placed.left, 64);
    else if (horizontal === 1) assert.ok(Math.abs((placed.left + placed.right) / 2 - 64) <= 2);
    else assert.ok(placed.right < 64 && placed.right >= 61);
    if (alignment <= 3) assert.ok(placed.bottom < 48 && placed.bottom >= 45);
    else if (alignment <= 6) assert.ok(Math.abs((placed.top + placed.bottom) / 2 - 48) <= 2);
    else assert.equal(placed.top, 48);
  });
}

it("honors inline alignment through the subtitles filter", async () => {
  const placed = await render("{\\an7\\pos(30,20)}HELLO", 128, 96, 2, "rgb24", "subtitles");
  assert.equal(placed.left, 30);
  assert.equal(placed.top, 20);
});

it("keeps simultaneous positioned events at separate anchors", async () => {
  const placed = await render("{\\pos(30,20)}HELLO\nDialogue: 0,0:00:00.00,0:00:01.00,Default,,0,0,0,,{\\pos(90,70)}HELLO");
  assert.ok(placed.left < 30 && placed.right > 90, JSON.stringify(placed));
  assert.ok(placed.top < 20 && placed.bottom >= 65 && placed.bottom < 70, JSON.stringify(placed));
});

it("ignores malformed positions and keeps the first valid position", async () => {
  const plain = await render("HELLO");
  assert.deepEqual(await render("{\\pos(,20)\\pos(NaN,20)}HELLO"), plain);
  assert.deepEqual(await render("{\\pos(30,20)\\pos(90,70)}HELLO"), await render("{\\pos(30,20)}HELLO"));
});

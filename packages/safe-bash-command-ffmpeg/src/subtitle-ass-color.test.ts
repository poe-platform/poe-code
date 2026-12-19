import assert from "node:assert/strict";
import { it } from "node:test";
import { readFileSync } from "node:fs";
import { assAst, MediaBudgetTracker } from "@poe-code/mp4-ast";
import { assCaptions } from "./ass-captions.js";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const fonts = Object.fromEntries(["DejaVuSans", "DejaVuSansMono"].map(name =>
  [`/${name}.ttf`, readFileSync(new URL(`../../safe-bash/tests/fixtures/subtitle-fonts/${name}.ttf`, import.meta.url))]));

function captions(text: string, primary = "&H00FFFFFF", font = "DejaVu Sans") {
  return `[Script Info]
ScriptType: v4.00+
PlayResX: 128
PlayResY: 96
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,${font},20,${primary},&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,2,4,4,4,1
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:00.00,0:00:01.00,Default,,0,0,0,,${text}
`;
}

async function render(text: string, format = "rgb24", primary = "&H00FFFFFF", font = "DejaVu Sans", filter = "ass") {
  const input = Buffer.alloc(128 * 96 * (format === "rgba" ? 4 : 3));
  const ass = captions(text, primary, font);
  const volume = Volume.fromJSON({ ...fonts, "/in": input, "/captions.ass": ass });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg",
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
      "-video_size", "128x96", "-framerate", "1", "-i", "/in", "-vf",
      `${filter}=filename=/captions.ass:alpha=1:fontsdir=/`, "-frames:v", "1",
      "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  assert.deepEqual(volume.readFileSync("/in"), input);
  assert.equal(volume.readFileSync("/captions.ass", "utf8"), ass);
  return volume.readFileSync("/out") as Buffer;
}

// FFmpeg 5.1.4/libass recorded maxima: plain=[255,255,255], red=[255,0,0].
// Both have the same 385 lit pixels at x=37..91, y=75..88. Compare color and
// unchanged glyph footprints separately: the portable bitmap font is different.
for (const format of ["rgb24", "rgba"]) {
  it(`renders ASS primary color without control glyphs in ${format}`, async () => {
    const plain = await render("HELLO", format);
    const red = await render(String.raw`{\1c&H0000FF&}HELLO`, format);
    const channels = format === "rgba" ? 4 : 3;
    assert.equal(red.length, plain.length);
    assert.ok(plain.some((value, i) => i % channels === 0 && value === 255));
    for (let i = 0; i < plain.length; i += channels) {
      assert.equal(plain[i], plain[i + 1]);
      assert.equal(plain[i], plain[i + 2]);
      assert.equal(red[i], plain[i], `same glyph footprint at pixel ${i / channels}`);
      assert.equal(red[i + 1], 0);
      assert.equal(red[i + 2], 0);
      if (channels === 4) assert.equal(red[i + 3], plain[i + 3]);
    }
  });
}

for (const reset of [String.raw`\r`, String.raw`\1c`, String.raw`\c`]) {
  it(`scopes primary color to following text and resets with ${reset}`, async () => {
    const plain = await render("HHHH", "rgb24", "&H0000FF00", "DejaVu Sans Mono");
    const mixed = await render(String.raw`H{\c&H0000FF&}HH{` + reset + "}H",
      "rgb24", "&H0000FF00", "DejaVu Sans Mono");
    let redPixels = 0;
    for (let i = 0; i < plain.length; i += 3) {
      assert.equal(plain[i], 0, "style primary color is green");
      assert.equal(plain[i + 2], 0);
      const lit = plain[i + 1]! > 0;
      assert.equal(mixed[i]! + mixed[i + 1]!, plain[i + 1], "override tags do not change layout");
      assert.equal(mixed[i + 2], 0);
      if (lit && mixed[i] === 255) redPixels++;
    }
    assert.ok(redPixels > 0, "override is red");
    assert.equal(mixed.findIndex((value, i) => i % 3 === 1 && value > 0),
      plain.findIndex((value, i) => i % 3 === 1 && value > 0), "leading text keeps style color");
    assert.equal(mixed.reduce((last, value, i) => i % 3 === 1 && value > 0 ? i : last, -1),
      plain.reduce((last, value, i) => i % 3 === 1 && value > 0 ? i : last, -1), "reset restores style color");
  });
}

it("uses the same ASS color rendering through subtitles", async () => {
  const text = String.raw`{\1c&H0000FF&}HELLO{\r}`;
  assert.deepEqual(await render(text, "rgb24", undefined, undefined, "subtitles"), await render(text));
});


it("restores the white style after an inline reset", async () => {
  assert.deepEqual(await render(String.raw`{\1c&H0000FF&}{\r}HELLO`), await render("HELLO"));
});

it("preserves color runs across line breaks and ignores non-command comments", async () => {
  assert.deepEqual(await render(String.raw`{\1c&H0000FF&}HE\NLLO`),
    await render(String.raw`HE\NLLO`, "rgb24", "&H000000FF"));
  assert.deepEqual(await render("{c&HFF&}HELLO"), await render("HELLO"));
});

it("bounds ASS color storage and checks cancellation inside a cue", async () => {
  const document = assAst().parse(new TextEncoder().encode(captions(String.raw`{\1c&H0000FF&}H`.repeat(2048))),
    { decodeSubtitles: false });
  const track = document.tracks[0]!;
  await assert.rejects(assCaptions(track, undefined, new MediaBudgetTracker({ maxMemoryBytes: 1024 })), /maxMemoryBytes/);
  const controller = new AbortController();
  const reason = new Error("stop caption colors");
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => {
    if (++checks === 20) controller.abort(reason);
  };
  await assert.rejects(assCaptions(track, undefined, budget, controller.signal), error => error === reason);
  assert.equal(checks, 20);
});

it("rejects oversized caption output without replacing the destination", async () => {
  const volume = Volume.fromJSON({ "/in": Buffer.alloc(128 * 96 * 3),
    "/captions.ass": captions(String.raw`{\1c&H0000FF&}HELLO`), "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: { maxOutputBytes: 100 } }), {
    command: "ffmpeg", args: ["-y", "-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24",
      "-video_size", "128x96", "-i", "/in", "-vf", "ass=/captions.ass",
      "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal(result.exitCode, 1, stderr);
  assert.ok(stderr.includes("maxOutputBytes"), stderr);
  assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
});

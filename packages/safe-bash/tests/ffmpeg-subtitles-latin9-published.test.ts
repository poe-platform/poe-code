import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg n8.1.4-42-g989534991c: A4 decodes as U+00A4 in Latin-1
// and U+20AC in Latin-9. With Liberation Sans the two 160x80 YUVA frames
// differ in 47 bytes. Reuse the checked-in DejaVu font and compare Unicode
// text and visible glyphs, allowing different font rasterization.
test("bundled subtitles distinguish the Latin-9 euro substitution from Latin-1 currency", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const planeBytes = 160 * 80;
  const input = Buffer.alloc(planeBytes * 4, 128);
  input.fill(20, 0, planeBytes);
  input.fill(40, planeBytes * 3);
  const captions = Buffer.from("1\n00:00:00,000 --> 00:00:02,000\nPrice \xa4\xa4\xa4\xa4\n\n", "latin1");
  await writeFuseFile(fs, "/in", input);
  await writeFuseFile(fs, "/font.ttf", readFileSync(new URL("./fixtures/subtitle-fonts/DejaVuSans.ttf", import.meta.url)));
  const frames: Buffer[] = [];

  for (const [charset, text] of [["ISO-8859-1", "Price ¤¤¤¤"], ["ISO-8859-15", "Price €€€€"]] as const) {
    let encodedFrame: Buffer | undefined;
    for (const utf8 of [false, true]) {
      const encoding = utf8 ? "UTF-8" : charset;
      const subtitle = utf8 ? Buffer.from(`1\n00:00:00,000 --> 00:00:02,000\n${text}\n\n`) : captions;
      await writeFuseFile(fs, "/captions.srt", subtitle);
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "error", "-y", "-filter_threads", "1", "-filter_complex_threads", "1",
          "-f", "rawvideo", "-pixel_format", "yuva444p", "-video_size", "160x80", "-framerate", "1",
          "-threads", "1", "-i", "/in", "-sub_charenc", encoding, "-i", "/captions.srt",
          "-map", "0:v", "-vf", `subtitles=filename=/captions.srt:charenc=${encoding}:fontsdir=/:force_style='Fontname=DejaVu Sans,Fontsize=18'`,
          "-fps_mode", "passthrough", "-pix_fmt", "yuva444p", "-threads", "1", "-f", "rawvideo", "/out",
          "-map", "1:s", "-c:s", "srt", "-f", "srt", "/decoded.srt"],
        stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) {
          reserved += bytes;
          peak = Math.max(peak, reserved);
          return () => { reserved -= bytes; };
        } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(Buffer.from(await readFuseFile(fs, "/decoded.srt")).toString(),
        `1\n00:00:00,000 --> 00:00:02,000\n${text}\n\n`);
      const frame = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(frame.length, input.length);
      assert.ok(!frame.subarray(0, planeBytes).equals(input.subarray(0, planeBytes)), "visible subtitle luma");
      assert.ok(frame.subarray(planeBytes * 3).equals(input.subarray(planeBytes * 3)), "unchanged alpha");
      if (utf8) assert.ok(frame.equals(encodedFrame!), `${charset} renders its decoded Unicode glyphs`);
      else { encodedFrame = frame; frames.push(frame); }
      assert.ok(Buffer.from(await readFuseFile(fs, "/in")).equals(input));
      assert.ok(Buffer.from(await readFuseFile(fs, "/captions.srt")).equals(subtitle));
      assert.ok(checks > 1, "rendering checks the caller CPU budget");
      assert.ok(peak > input.length && peak <= 514 * 1024 * 1024, "bounded runtime and transfer memory");
      assert.equal(reserved, 0, "all memory reservations released");
    }
  }
  assert.ok(!frames[0]!.equals(frames[1]!), "currency and euro signs must have distinct visible glyphs");
});

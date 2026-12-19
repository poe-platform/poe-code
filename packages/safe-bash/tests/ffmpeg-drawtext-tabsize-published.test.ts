import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

async function render(fs: ReturnType<typeof createMemoryFuseFileSystem>, text: string, tabsize?: string) {
  let stderr = "";
  let reserved = 0;
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "rgb24",
      "-video_size", "128x96", "-framerate", "1", "-i", "/in",
      "-vf", `drawtext=fontfile=/DejaVuSans.ttf:text=${text}:fontsize=20:fontcolor=white:x=8:y=8${tabsize === undefined ? "" : `:tabsize=${tabsize}`}`,
      "-frames:v", "1", "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes) {
      reserved += bytes;
      return () => { reserved -= bytes; };
    } }
  });
  assert.equal(reserved, 0, "rendering must release caller memory");
  return { ...result, stderr, bytes: await readFuseFile(fs, "/out") };
}

// Recorded @ffmpeg/core 0.12.10: I<TAB>I expands from x=9..23 to x=9..59
// for tabsize=1 versus 8. Check the effect within the bundled renderer without
// requiring identical glyph rasters across FFmpeg builds.
test("bundled drawtext uses tabsize for tab stops and defaults to four spaces", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = new Uint8Array(128 * 96 * 3);
  await writeFuseFile(fs, "/in", input);
  await writeFuseFile(fs, "/DejaVuSans.ttf", readFileSync(new URL("./fixtures/subtitle-fonts/DejaVuSans.ttf", import.meta.url)));
  const outputs = [];
  for (const tabsize of ["1", "8", undefined, "4"]) {
    const result = await render(fs, "I\tI", tabsize);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.bytes.length, input.length);
    outputs.push(result.bytes);
  }
  const [narrow, wide, defaultSize, four] = outputs;
  assert.deepEqual(defaultSize, four);
  assert.notDeepEqual(narrow, wide);
  const columns = outputs.slice(0, 2).map(bytes => {
    const visible = new Set<number>();
    for (let i = 0; i < bytes.length; i += 3) {
      if (bytes[i]! > 0) visible.add((i / 3) % 128);
    }
    assert.ok(visible.size > 0, "the text must render visible glyphs");
    return [...visible].sort((a, b) => a - b);
  });
  assert.equal(columns[0]![0], columns[1]![0], "tabsize must preserve the first glyph's position");
  assert.ok(columns[1]!.at(-1)! > columns[0]!.at(-1)!, "larger tab stops must move the second glyph right");
  assert.equal(columns[0]!.length, columns[1]!.length, "tabsize must preserve glyph widths");

  const plain = await render(fs, "II", "1");
  assert.equal(plain.exitCode, 0, plain.stderr);
  for (const tabsize of ["8", "0", "2147483647"]) {
    const result = await render(fs, "II", tabsize);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.bytes, plain.bytes, "tabsize must not affect text without tabs");
  }
  for (const tabsize of ["-1", "2147483648", "bogus"]) {
    const result = await render(fs, "I\tI", tabsize);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("tabsize"), result.stderr);
    assert.deepEqual(result.bytes, plain.bytes, "invalid tabsize must preserve existing output");
  }
  assert.deepEqual(await readFuseFile(fs, "/in"), input);
});

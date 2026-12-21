import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import fixture from "./fixtures/ffprobe-gif-picture-types.json" with { type: "json" };

// Recorded FFprobe 7.0.2: comments and pixel aspect do not change GIF picture types.
for (const [aspect, ratio, comment] of [
  [0, undefined, ""],
  [113, "2:1", "21fe034f6e650354776f00"],
  [49, "1:1", "21fe034f6e650021fe0354776f00"]
] as const) {
  test(`bundled FFprobe retains GIF picture types with aspect byte ${aspect}`, async t => {
    const source = Buffer.from(fixture.inputHex, "hex");
    source[12] = aspect;
    const paletteEnd = 13 + 256 * 3;
    const bytes = Buffer.concat([source.subarray(0, paletteEnd), Buffer.from(comment, "hex"), source.subarray(paletteEnd)]);
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/clip.gif", bytes);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand({ limits: { maxInputBytes: bytes.length, maxOutputBytes: 4096 } }).execute({
      command: "ffprobe", args: ["-v", "error", "-show_entries",
        "frame=sample_aspect_ratio,pix_fmt,pict_type:frame_tags", "-of", "json", "/clip.gif"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(JSON.parse(stdout), {
      frames: fixture.frames.map(frame => ({ ...frame, ...(ratio ? { sample_aspect_ratio: ratio } : {}) }))
    });
  });
}

test("bundled FFprobe classifies the first GIF picture of each loop as I", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  // Three full-canvas images, with a NETSCAPE extension requesting two plays.
  await writeFuseFile(fs, "/clip.gif", Buffer.from("47494638396102000200800000ff000000ff0021ff0b4e45545343415045322e30030102000021f90404040000002c0000000002000200000204044330050021f90404050000002c00000000020002000002040cc110050021f90404060000002c000000000200020000020404433005003b", "hex"));
  let stdout = "", stderr = "";
  const result = await createFfprobeCommand().execute({
    command: "ffprobe", args: ["-v", "error", "-ignore_loop", "0", "-show_entries",
      "frame=pts,duration,pix_fmt,pict_type,key_frame", "-of", "json", "/clip.gif"],
    fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  assert.deepEqual(JSON.parse(stdout), { frames: [
    { pts: 0, duration: 4, pix_fmt: "bgra", pict_type: "I", key_frame: 1 },
    { pts: 4, duration: 5, pix_fmt: "bgra", pict_type: "P", key_frame: 0 },
    { pts: 9, duration: 6, pix_fmt: "bgra", pict_type: "P", key_frame: 0 },
    { pts: 15, duration: 4, pix_fmt: "bgra", pict_type: "I", key_frame: 1 },
    { pts: 19, duration: 5, pix_fmt: "bgra", pict_type: "P", key_frame: 0 },
    { pts: 24, duration: 6, pix_fmt: "bgra", pict_type: "P", key_frame: 0 }
  ] });
});

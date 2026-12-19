import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { allMediaAsts, ffmpegCommands } from "../src/commands/ffmpeg/portable.js";

test("bundled ffmpeg removes and replaces MOV fragmentation flags", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  const asts = allMediaAsts();
  const mp4 = asts.find(ast => ast.id === "mp4")!;
  const image2 = asts.find(ast => ast.id === "image2")!;
  const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  const input = mp4.serialize(image2.parse(image), { videoCodec: "copy" });
  const packets = mp4.parse(input).tracks[0]!.samples.map(sample => new Uint8Array(sample.data));
  try {
    await writeFuseFile(fs, "/in.mp4", input);
    for (const [flags, fragmented, faststart] of [
      ["+empty_moov+frag_keyframe", true, false],
      ["+empty_moov+frag_keyframe -movflags -empty_moov-frag_keyframe", false, false],
      ["+empty_moov+frag_keyframe -movflags faststart", false, true]
    ] as const) {
      const result = await shell.exec(`ffmpeg -y -i /in.mp4 -c copy -movflags ${flags} /out.mp4`);
      assert.equal(result.exitCode, 0, result.stderr);
      const output = mp4.parse(await readFuseFile(fs, "/out.mp4"));
      assert.equal(output.boxes!.some(box => box.type === "moof"), fragmented);
      if (!fragmented) assert.equal(output.faststart, faststart);
      assert.deepEqual(output.tracks[0]!.samples.map(sample => new Uint8Array(sample.data)), packets);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

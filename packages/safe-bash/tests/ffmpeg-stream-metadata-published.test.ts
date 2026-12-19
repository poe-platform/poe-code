import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource, type CommandDefinition } from "safe-bash-contracts";
import { createFfmpegCommand, createFfprobeCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg assigns, replaces and deletes arbitrary Matroska stream tags", async () => {
  const fs = createMemoryFuseFileSystem();
  const ffmpeg = createFfmpegCommand(), ffprobe = createFfprobeCommand();
  const run = async (command: CommandDefinition, args: string[]) => {
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const result = await command.execute({ command: command.name, args, fs, cwd: "/", env: {},
      stdin: toByteSource(""), signal: AbortSignal.timeout(10000),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    return Buffer.concat(stdout).toString();
  };
  try {
    await writeFuseFile(fs, "/in.mkv", readFileSync(new URL(
      "../../safe-bash-command-ffmpeg/src/fixtures/metadata-map/input.mkv", import.meta.url
    )));
    await writeFuseFile(fs, "/in.meta", new TextEncoder().encode(
      ";FFMETADATA1\ntitle=Album\nartist=Global\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=10\ntitle=First\nartist=Ann\n" +
      "[CHAPTER]\nTIMEBASE=1/1000\nSTART=10\nEND=20\ntitle=Second\nartist=Bob\n"
    ));
    const cases = [
      {
        input: "/in.mkv", output: "/assigned.mkv",
        options: ["-metadata:s", "artist=Pat", "-metadata:s", "garden=green", "-metadata:s", "title=Edited", "-metadata:s", "language=deu"],
        tags: [["Pat", "green"], ["Pat", "green"]]
      },
      {
        input: "/assigned.mkv", output: "/replaced.mkv",
        options: ["-metadata:s:a:0", "ARTIST=Ann", "-metadata:s:0", "GARDEN=red"],
        tags: [["Ann", "red"], ["Pat", "green"]]
      },
      {
        input: "/replaced.mkv", output: "/deleted.mkv",
        options: ["-metadata:s:a:1", "artist=", "-metadata:s:1", "garden="],
        tags: [["Ann", "red"], [undefined, undefined]]
      }
    ];
    for (const { input, output, options, tags } of cases) {
      await run(ffmpeg, ["-y", "-v", "error", "-i", input, "-f", "ffmetadata", "-i", "/in.meta", "-map", "0:a", "-c", "copy",
        "-map_metadata", "1", "-map_chapters", "-1", ...options, output]);
      const document = JSON.parse(await run(ffprobe, ["-v", "error", "-show_streams", "-show_format", "-show_chapters", "-of", "json", output]));
      assert.equal(document.streams.length, 2);
      for (const [index, stream] of document.streams.entries()) {
        assert.deepEqual([stream.tags.ARTIST, stream.tags.GARDEN], tags[index], `${output} stream ${index}`);
        assert.equal(stream.tags.title, "Edited");
        assert.equal(stream.tags.language, "deu");
      }
      assert.equal(document.format.tags.title, "Album");
      assert.equal(document.format.tags.ARTIST, "Global");
      assert.equal(document.format.tags.GARDEN, undefined);
      assert.deepEqual(document.chapters, []);
    }
    await run(ffmpeg, ["-v", "error", "-i", "/in.mkv", "-map", "0:a", "-c", "copy",
      "-metadata:s:a:0", "handler_name=Camera", "-metadata:s:a:1", "handler_name=Voice", "/handlers.mp4"]);
    await run(ffmpeg, ["-v", "error", "-i", "/handlers.mp4", "-map", "0:a", "-c", "copy", "/handlers.mkv"]);
    const document = JSON.parse(await run(ffprobe, ["-v", "error", "-show_streams", "-of", "json", "/handlers.mkv"]));
    assert.deepEqual(document.streams.map((stream: { tags: Record<string, string> }) => stream.tags.HANDLER_NAME),
      ["Camera", "Voice"]);
  } finally {
    await fs.destroy();
  }
});

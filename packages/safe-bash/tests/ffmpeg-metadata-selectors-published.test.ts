import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg maps the first metadata source match to every matching destination", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  const input = readFileSync(new URL("../../safe-bash-command-ffmpeg/src/fixtures/metadata-map/input.mkv", import.meta.url));
  const alice = ["Alice", "eng", undefined];
  const bob = ["Bob", "fra", undefined];
  const empty = [undefined, "und", undefined];
  try {
    await writeFuseFile(fs, "/in.mkv", input);
    await writeFuseFile(fs, "/in.meta", new TextEncoder().encode(";FFMETADATA1\nartist=Pat\n"));
    const cases = [
      { options: "-map_metadata:s 0:s:m:language:fra", tags: [bob, bob] },
      { options: "-map_metadata:s 0:s:a:m:title:Bob", tags: [bob, bob] },
      { options: "-map_metadata:s 0:s:m:language", tags: [alice, alice] },
      { options: "-map_metadata:s 0:s:m:title", tags: [alice, alice] },
      { options: "-map_metadata:s:0 0:s:1", tags: [bob, empty] },
      { options: "-map_metadata:s:a:1 0:s:a:0", tags: [empty, alice] },
      // Explicit mappings start with empty output dictionaries, even when input tags match.
      { options: "-map_metadata:s:m:language:fra 0:s:0", tags: [empty, empty] },
      { options: "-map_metadata:s:m:language 0:s:0", tags: [empty, empty] },
      { options: "-map_metadata:s:m:title:Alice 0:s:0", tags: [empty, empty] },
      // Later mappings see tags written by earlier mappings and preserve existing values.
      { options: "-map_metadata:s 0:s:1 -map_metadata:s:m:language:fra 1:g",
        tags: [["Bob", "fra", "Pat"], ["Bob", "fra", "Pat"]] },
      { options: "-map_metadata:s:0 0:s:1 -map_metadata:s:a:m:title 1:g",
        tags: [["Bob", "fra", "Pat"], empty] },
      { options: "-map_metadata:s 0:s:1 -map_metadata:s:m:language:eng 1:g", tags: [bob, bob] },
      { options: "-map_metadata:s 0:s:m:language -map_metadata:s 0:s:1", tags: [alice, alice] }
    ];
    const command = "ffmpeg -y -v error -i /in.mkv -f ffmetadata -i /in.meta -map 0:a -c copy -map_chapters -1";
    for (const { options, tags } of cases) {
      const result = await shell.exec(`${command} ${options} /out.mkv`);
      assert.equal(result.exitCode, 0, `${options}: ${result.stderr}`);
      const probe = await shell.exec("ffprobe -v error -show_streams -of json /out.mkv");
      assert.equal(probe.exitCode, 0, probe.stderr);
      const streams = JSON.parse(probe.stdout).streams as { tags?: Record<string, string> }[];
      assert.deepEqual(streams.map(({ tags }) => [tags?.title, tags?.language ?? "und", tags?.ARTIST]), tags, options);
    }
    for (const source of ["0:s:m:language:missing", "0:s:m:missing"]) {
      const result = await shell.exec(`${command} -map_metadata:s ${source} /missing.mkv`);
      assert.notEqual(result.exitCode, 0, source);
      assert.ok(result.stderr.includes("does not match") && result.stderr.includes(source.slice(4)), result.stderr);
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.mkv")), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

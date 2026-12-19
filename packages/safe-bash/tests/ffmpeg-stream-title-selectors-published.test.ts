import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand, createFfprobeCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg applies stream assignments to inherited title metadata matches", async () => {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context = { fs, cwd: "/", env: {}, stdin: toByteSource(""),
    stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } },
    signal: AbortSignal.timeout(10000) };
  const input = readFileSync(new URL("../../safe-bash-command-ffmpeg/src/fixtures/metadata-map/input.mkv", import.meta.url));
  try {
    await writeFuseFile(fs, "/in.mkv", input);
    await writeFuseFile(fs, "/in.meta", new TextEncoder().encode(";FFMETADATA1\ntitle=Album\nartist=Pat\n"));
    // FFmpeg applies output assignments after inheriting stream metadata.
    for (const [selector, titles] of [
      ["m:title:Alice", ["Edited", "Bob"]],
      ["a:m:title:Bob", ["Alice", "Edited"]],
      ["m:title", ["Edited", "Edited"]],
      ["m:title:missing", ["Alice", "Bob"]],
      ["m:missing", ["Alice", "Bob"]],
      ["m:language:fra", ["Alice", "Edited"]]
    ] as const) {
      stdout.length = 0;
      stderr.length = 0;
      const result = await createFfmpegCommand().execute({ ...context, command: "ffmpeg",
        args: ["-y", "-v", "error", "-i", "/in.mkv", "-f", "ffmetadata", "-i", "/in.meta", "-map", "0:a",
          "-c", "copy", "-map_metadata", "1", "-map_chapters", "-1", `-metadata:s:${selector}`, "title=Edited", "/out.mkv"] });
      assert.equal(result.exitCode, 0, `${selector}: ${Buffer.concat(stderr)}`);
      const probe = await createFfprobeCommand().execute({ ...context, command: "ffprobe",
        args: ["-v", "error", "-show_streams", "-show_format", "-show_chapters", "-of", "json", "/out.mkv"] });
      assert.equal(probe.exitCode, 0, Buffer.concat(stderr).toString());
      const output = JSON.parse(Buffer.concat(stdout).toString());
      assert.deepEqual(output.streams.map((stream: { tags: Record<string, string> }) =>
        [stream.tags.title, stream.tags.language]), [[titles[0], "eng"], [titles[1], "fra"]], selector);
      assert.equal(output.format.tags.title, "Album", selector);
      assert.equal(output.format.tags.ARTIST, "Pat", selector);
      assert.deepEqual(output.chapters, [], selector);
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.mkv")), input);
  } finally {
    await fs.destroy();
  }
});

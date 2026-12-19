import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

const timestamp = (second: number) => `${String(Math.floor(second / 60)).padStart(2, "0")}:${String(second % 60).padStart(2, "0")}`;
const cues = Array.from({ length: 16 }, (_, i) => ({
  start: timestamp(2 * i), end: timestamp(2 * i + 1), text: `Café 東京 ${i}`
}));
const input = cues.map((cue, i) => `${i + 1}\n00:${cue.start},000 --> 00:${cue.end},000\n${cue.text}\n\n`).join("");
// Recorded upstream FFmpeg WebVTT formatting: no cue indices or zero hours.
const expected = Buffer.from("WEBVTT\n\n" + cues.map(cue => `${cue.start}.000 --> ${cue.end}.000\n${cue.text}\n`).join("\n"));
const script = "ffmpeg -v error -y -f srt -i /in -f webvtt /out";

for (const existing of [false, true]) {
  test(`bundled SubRip conversion admits memory before ${existing ? "replacing" : "creating"} output`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands({ limits: { memoryBytes: 256 * 1024 * 1024 } }));
    try {
      await writeFuseFile(fs, "/in", Buffer.from(input));
      if (existing) await writeFuseFile(fs, "/out", Buffer.from("KEEP"));
      for (const maxMemoryBytes of [1, 256 * 1024 * 1024]) {
        await assert.rejects(shell.exec(script, { limits: { maxMemoryBytes } }), { name: "ShellLimitError" });
        if (existing) assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), "KEEP");
        else await assert.rejects(readFuseFile(fs, "/out"), { code: "ENOENT" });
      }
      const result = await shell.exec(script, { limits: { maxMemoryBytes: 258 * 1024 * 1024 } });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(expected.byteLength, 653);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}

for (const maxOutputBytes of [652, 653]) {
  test(`bundled SubRip conversion keeps its ${maxOutputBytes}-byte output limit independent of memory`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands({ limits: {
      memoryBytes: 256 * 1024 * 1024, maxOutputBytes
    } }));
    try {
      await writeFuseFile(fs, "/in", Buffer.from(input));
      const result = await shell.exec("ffmpeg -v error -f srt -i /in -f webvtt pipe:1", {
        limits: { maxMemoryBytes: 258 * 1024 * 1024 }
      });
      if (maxOutputBytes === expected.byteLength) {
        assert.equal(result.exitCode, 0, result.stderr);
        assert.deepEqual(Buffer.from(result.stdout), expected);
      } else {
        assert.notEqual(result.exitCode, 0);
        assert.match(result.stderr, /output limit exceeded/);
        // Pipe output is streamed; earlier admitted cues may already be written.
        const bytes = Buffer.from(result.stdout);
        assert.ok(bytes.byteLength <= maxOutputBytes);
        assert.deepEqual(bytes, expected.subarray(0, bytes.byteLength));
      }
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}

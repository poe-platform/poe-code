import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

const input = "[INFORMATION]\n[TITLE]Fixture\n[END INFORMATION]\n[SUBTITLE]\n00:00:01.24,00:00:02.80\nFirst line[br]continuation\n\n00:00:03.40,00:00:05.00\nLast & final\n";

test("bundled ffprobe preserves SubViewer packet bytes and accepts mixed fractional precision", async () => {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    for (const [source, pts, duration] of [
      [input, 1240, 1560],
      [input.replace("00:00:01.24,00:00:02.80", "00:00:01.2,00:00:02.800")
        .replace("00:00:03.40,00:00:05.00", "00:00:03.400,00:00:05.0"), 1200, 1600]
    ] as const) for (const route of ["detected", "explicit", "bom", "stdin"]) {
      const bytes = new TextEncoder().encode((route === "bom" ? "\uFEFF" : "") + source);
      await writeFuseFile(fs, "/input", bytes);
      stdout.length = 0;
      stderr.length = 0;
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", args: ["-v", "error", ...(route === "explicit" ? ["-f", "subviewer"] : []),
          "-show_packets", "-show_entries", "stream=codec_name,codec_type,time_base:format=format_name:format_tags:packet=pts,duration,size,data,data_hash",
          "-show_data", "-show_data_hash", "sha256", "-of", "json", route === "stdin" ? "pipe:0" : "/input"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: route === "stdin" ? (async function* () {
          for (let offset = 0; offset < bytes.length; offset += 3) yield bytes.subarray(offset, offset + 3);
        })() : toByteSource(""),
        stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } }
      });
      assert.equal(result.exitCode, 0, `${route}: ${Buffer.concat(stderr)}`);
      const output = JSON.parse(Buffer.concat(stdout).toString());
      assert.deepEqual(output.streams, [{ codec_name: "subviewer", codec_type: "subtitle", time_base: "1/1000" }], route);
      assert.equal(output.format.format_name, "subviewer", route);
      assert.equal(output.format.tags.title, "Fixture", route);
      assert.deepEqual(output.packets, [
        { pts, duration, size: "26",
          data: "\n00000000: 4669 7273 7420 6c69 6e65 5b62 725d 636f  First line[br]co\n00000010: 6e74 696e 7561 7469 6f6e                 ntinuation\n",
          data_hash: "SHA256:" + createHash("sha256").update("First line[br]continuation").digest("hex") },
        { pts: 3400, duration: 1600, size: "12",
          data: "\n00000000: 4c61 7374 2026 2066 696e 616c            Last & final\n",
          data_hash: "SHA256:" + createHash("sha256").update("Last & final").digest("hex") }
      ], route);
      assert.deepEqual(await readFuseFile(fs, "/input"), bytes);
    }
  } finally {
    await fs.destroy();
  }
});

test("bundled ffmpeg decodes SubViewer line breaks for WebVTT output", async () => {
  const fs = createMemoryFuseFileSystem();
  const stderr: Uint8Array[] = [];
  try {
    await writeFuseFile(fs, "/input.sub", new TextEncoder().encode(input));
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-i", "/input.sub", "/out.vtt"],
      fs, cwd: "/", env: {}, stdin: toByteSource(""), signal: AbortSignal.timeout(10000),
      stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } }
    });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out.vtt")),
      "WEBVTT\n\n00:01.240 --> 00:02.800\nFirst line\ncontinuation\n\n00:03.400 --> 00:05.000\nLast & final\n");
  } finally {
    await fs.destroy();
  }
});

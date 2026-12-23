import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Standalone fixture and expected dispositions recorded with FFprobe 7.0.2.
const bytes = new TextEncoder().encode("WEBVTT\n\n00:00.200 --> 00:00.900\nHello\n\n");
const entries = "stream=index,codec_name:stream_disposition=captions,descriptions,metadata";

it.each([
  ["0", 0, 0, 0],
  ["65536", 1, 0, 0],
  ["131072", 0, 1, 0],
  ["262144", 0, 0, 1],
  ["196608", 1, 1, 0],
  ["2147483647", 1, 1, 1]
] as const)("accepts decimal WebVTT kind %s", async (kind, captions, descriptions, metadata) => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.vtt", bytes);
  const args = ["-v", "error", "-kind", kind, "-show_entries", entries, "-of", "json", "in.vtt"];
  let output = "", diagnostic = "";
  const result = await createFfprobeCommand({ limits: {
    maxInputBytes: bytes.length, maxOutputBytes: 4096, maxMemoryBytes: 1048576
  } }).execute({
    command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
  });
  expect(result.exitCode, diagnostic).toBe(0);
  expect(JSON.parse(output)).toEqual({ programs: [], stream_groups: [], streams: [{
    index: 0, codec_name: "webvtt", disposition: { captions, descriptions, metadata }
  }] });
});

it("supports decimal kinds through synchronous probing", () => {
  const output = evalSyncFfprobe(bytes, ["-kind", "196608", "-show_entries", entries, "-of", "json", "in.vtt"], () => bytes);
  expect(output).toBeDefined();
  expect(JSON.parse(output!).streams[0].disposition).toEqual({ captions: 1, descriptions: 1, metadata: 0 });
});

it("preserves WebM dispositions when a standalone WebVTT kind is supplied", () => {
  const webm = readFileSync(new URL("./fixtures/mp4-ast/webvtt-metadata.webm", import.meta.url));
  const output = evalSyncFfprobe(webm, ["-kind", "196608", "-show_entries", entries, "-of", "json", "in.webm"], () => webm);
  expect(output).toBeDefined();
  expect(JSON.parse(output!).streams[0].disposition).toEqual({ captions: 0, descriptions: 0, metadata: 1 });
});

it("preserves disposition bits outside the named WebVTT kinds", () => {
  const output = evalSyncFfprobe(bytes, ["-kind", "1", "-show_entries", "stream_disposition=default,captions", "-of", "json", "in.vtt"], () => bytes);
  expect(output).toBeDefined();
  expect(JSON.parse(output!).streams[0].disposition).toEqual({ default: 1, captions: 0 });
});

it.each(["maxMemoryBytes", "maxOutputBytes"] as const)("retains %s with a decimal kind", async limit => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.vtt", bytes);
  let diagnostic = "";
  const result = await createFfprobeCommand({ limits: { [limit]: 1 } }).execute({
    command: "ffprobe", ...createCommandArguments(["-kind", "196608", "-show_streams", "in.vtt"]), cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write() {} },
    stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
  });
  expect(result.exitCode).toBe(1);
  expect(diagnostic).toContain(limit);
});

it.each(["-1", "2147483648", "4295032832", "999999999999999999999999", "65536x", "", "NaN", "Infinity"])(
  "rejects invalid WebVTT kind %j before reading media", async kind => {
    let diagnostic = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(["-kind", kind, "missing.vtt"]), cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
      signal: new AbortController().signal, stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write() {} },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode).toBe(1);
    expect(diagnostic).toContain("-kind");
    expect(diagnostic).not.toContain("ENOENT");
  }
);

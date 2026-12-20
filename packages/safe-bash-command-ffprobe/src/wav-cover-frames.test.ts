import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { encodeId3 } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded FFprobe output for 800 PCM16 samples and a 270-byte ID3v2.3 JPEG.
const input = readFileSync(new URL("./fixtures/wav-jpeg-cover.wav", import.meta.url));
const title = encodeId3({ title: "Title only" }, [], [], 3);
const titleChunk = Buffer.alloc(8 + title.length + title.length % 2);
titleChunk.write("ID3 ");
titleChunk.writeUInt32LE(title.length, 4);
titleChunk.set(title, 8);
for (const cover of [true, false]) for (const afterData of [false, true]) for (const explicit of [false, true]) {
  it(`lists WAV video frames, cover=${cover}, ID3 after data=${afterData}, forced format=${explicit}`, async () => {
    const id3 = cover ? input.subarray(36, 354) : titleChunk;
    const bytes = Buffer.concat([input.subarray(0, 36),
      ...(afterData ? [input.subarray(354), id3] : [id3, input.subarray(354)])]);
    bytes.writeUInt32LE(bytes.length - 8, 4);
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/in.wav", bytes);
    const args = ["-v", "error", "-select_streams", "v", ...(explicit ? ["-f", "wav"] : []),
      "-show_entries", "frame=stream_index,width,height", "-of", "json", "/in.wav"];
    let output = "", stderr = "";
    const result = await createFfprobeCommand({ limits: {
      maxInputBytes: bytes.length, maxOutputBytes: 8192, maxMemoryBytes: 8388608, maxCpuMs: 1000
    } }).execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, stderr).toBe(0);
    const expected = { frames: cover ? [{ stream_index: 1, width: 16, height: 8 }] : [] };
    expect(JSON.parse(output)).toEqual(expected);
    expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
  });
}

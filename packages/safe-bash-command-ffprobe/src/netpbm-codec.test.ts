import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded FFprobe WASM 5.1.4 output, with the n7 stream_groups field.
const bytes = Buffer.from("50360a3420320a3235350a00070e151c232a31383f464d545b626970777e858c939aa1", "hex");
const args = ["-v", "error", "-show_entries", "stream=codec_name,codec_long_name", "-of", "json", "/in.ppm"];
const expected = {
  programs: [], stream_groups: [],
  streams: [{ codec_name: "ppm", codec_long_name: "PPM (Portable PixelMap) image" }]
};

it("reports the Netpbm descriptor through the asynchronous command", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.ppm", bytes);
    let output = "", diagnostic = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(args),
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, diagnostic).toBe(0);
    expect(diagnostic).toBe("");
    expect(JSON.parse(output)).toEqual(expected);
  } finally {
    await fs.destroy();
  }
});

it("reports the Netpbm descriptor through the synchronous probe", () => {
  expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
});

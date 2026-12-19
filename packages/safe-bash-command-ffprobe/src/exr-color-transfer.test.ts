import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import cases from "./fixtures/exr-format.json" with { type: "json" };

// FFmpeg n7.0.2 default-gamma EXR reports linear on both streams and frames.
it.each(cases)("reports OpenEXR color transfer for $name", async ({ inputHex }) => {
  const bytes = Buffer.from(inputHex, "hex");
  const args = ["-v", "error", "-show_entries", "stream=color_transfer:frame=color_transfer", "-of", "json", "/in.exr"];
  const expected = {
    programs: [], stream_groups: [],
    streams: [{ color_transfer: "linear" }], frames: [{ color_transfer: "linear" }]
  };
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.exr", bytes);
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
    expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
  } finally {
    await fs.destroy();
  }
});

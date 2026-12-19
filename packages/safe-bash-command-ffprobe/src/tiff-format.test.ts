import { describe, expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import cases from "./fixtures/tiff-format.json" with { type: "json" };

// Recorded FFprobe WASM 5.1.4 results for independent 4x2 single-strip RGB TIFFs.
describe.each(cases)("TIFF format: $name", ({ args, inputHex, expected }) => {
  const bytes = Buffer.from(inputHex, "hex");

  it("reports the selected demuxer through the asynchronous command", async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, args.at(-1)!, bytes);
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

  it("reports the selected demuxer through the synchronous probe", () => {
    expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
  });
});

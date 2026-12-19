import { describe, expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";
import cases from "./fixtures/exr-aspect-ratio.json" with { type: "json" };

// Recorded FFprobe WASM ratios with the FFmpeg n7.0.2 section schema.
// 4x2 uncompressed RGB, RGBA and grayscale scanlines, half and float samples.
describe.each(cases)("OpenEXR aspect ratio: $name", ({ args, inputHex, expected }) => {
  it("reports stream and frame ratios from the header", async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.exr", Buffer.from(inputHex, "hex"));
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
});

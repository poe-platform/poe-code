import { describe, expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import cases from "./fixtures/exr-format.json" with { type: "json" };

// Recorded FFprobe WASM output with FFmpeg n7.0.2 image demuxer names.
// Both inputs are 4x2 uncompressed scanlines, with half or float samples.
describe.each(cases)("OpenEXR format: $name", ({ args, inputHex, expected }) => {
  const bytes = Buffer.from(inputHex, "hex");

  it.each([false, true])("reports the format with explicit image2: %s", async explicit => {
    const selectedArgs = explicit ? ["-f", "image2", ...args] : args;
    const selectedOutput = explicit
      ? { format: { format_name: "image2", format_long_name: "image2 sequence" } }
      : expected;
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.exr", bytes);
      let output = "", diagnostic = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", ...createCommandArguments(selectedArgs),
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, diagnostic).toBe(0);
      expect(diagnostic).toBe("");
      expect(JSON.parse(output)).toEqual(selectedOutput);
    } finally {
      await fs.destroy();
    }
  });
});

it.each([false, true])("detects OpenEXR bytes without an extension, explicit image2: %s", explicit => {
  const { args, inputHex, expected } = cases[0]!;
  const renamedArgs = [...args.slice(0, -1), "/input"];
  const selectedArgs = explicit ? ["-f", "image2", ...renamedArgs] : renamedArgs;
  expect(JSON.parse(evalSyncFfprobe(undefined, selectedArgs, () => Buffer.from(inputHex, "hex"))!))
    .toEqual(explicit ? { format: { format_name: "image2", format_long_name: "image2 sequence" } } : expected);
});

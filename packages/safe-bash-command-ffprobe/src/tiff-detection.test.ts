import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";
import cases from "./fixtures/tiff-detection.json" with { type: "json" };

// Recorded FFprobe 5.1.4 dimensions, with FFmpeg 7 stream_groups projection.
// Independent 4x2 RGB single-strip TIFFs in both byte orders.
it.each(cases)("detects TIFF content: $name", async ({ args, inputHex, expected }) => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, args.at(-1)!, Buffer.from(inputHex, "hex"));
    let output = "";
    let stderr = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(args),
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    expect(stderr).toBe("");
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(output)).toEqual(expected);
  } finally { await fs.destroy(); }
});

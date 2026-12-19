import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import cases from "./fixtures/netpbm-format.json" with { type: "json" };

// Recorded FFprobe WASM 5.1.4 output for independent 4x2 Netpbm images.
// Header detection also matches FFmpeg n7.0.2 libavformat/img2dec.c.
it.each(cases)("reports the detected Netpbm format: $name", async ({ args, inputHex, expected }) => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, args.at(-1)!, Buffer.from(inputHex, "hex"));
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

it.each(cases.filter(({ name }) => [
  "pbm/1/1/format", "pgm/1/8/format", "ppm/3/8/format", "pam/3/8/format-comment",
  "ppm/3/8/format-explicit", "ppm/3/8/format-space", "pam/3/8/format"
].includes(name)))("reports the Netpbm format synchronously: $name", ({ args, inputHex, expected }) => {
  expect(JSON.parse(evalSyncFfprobe(undefined, args, () => Buffer.from(inputHex, "hex"))!)).toEqual(expected);
});

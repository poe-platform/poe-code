import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import cases from "./fixtures/qoi-format.json" with { type: "json" };

// Recorded FFprobe WASM 5.1.4 output with the FFmpeg 7 stream_groups wrapper.
// QOI pipe detection also matches FFmpeg n7.0.2 libavformat/img2dec.c.
it.each(cases)("reports QOI metadata: $name", async ({ args, inputHex, expected }) => {
  const bytes = Buffer.from(inputHex, "hex");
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

it.each(cases.filter(({ name }) => ["3/0/format", "3/0/format-explicit"].includes(name)))(
  "reports QOI format synchronously: $name", ({ args, inputHex, expected }) => {
    expect(JSON.parse(evalSyncFfprobe(undefined, args, () => Buffer.from(inputHex, "hex"))!)).toEqual(expected);
  }
);

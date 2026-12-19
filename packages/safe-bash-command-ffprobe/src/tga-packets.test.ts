import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import cases from "./fixtures/tga-packets.json" with { type: "json" };

// Recorded FFprobe WASM 5.1.4 output; FFmpeg n7.0.2 img2dec.c assigns
// packet positions only for pipe demuxers, not standalone image2 files.
it.each(cases)("omits unknown TGA packet positions: $name", async ({ args, inputHex, expected }) => {
  const bytes = Buffer.from(inputHex, "hex");
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.tga", bytes);
    let output = "", diagnostic = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, diagnostic).toBe(0);
    expect(diagnostic).toBe("");
    expect(JSON.parse(output)).toEqual(expected);
  } finally { await fs.destroy(); }
});

it("omits unknown TGA positions synchronously", () => {
  const { args, inputHex, expected } = cases[0]!;
  expect(JSON.parse(evalSyncFfprobe(undefined, args, () => Buffer.from(inputHex, "hex"))!)).toEqual(expected);
});

it.each(["/in.qoi", "-"])("preserves the QOI pipe packet position from %s", async filename => {
  const bytes = Buffer.from("716f696600000004000000020300fe1234567fc0feabcdef0900fe808080fe0000000000000000000001", "hex");
  const args = ["-v", "error", "-show_entries", "packet=size,pos:format=format_name", "-of", "json", filename];
  const fs = createMemoryFuseFileSystem();
  try {
    if (filename !== "-") await writeFuseFile(fs, filename, bytes);
    let output = "", diagnostic = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { yield bytes; } },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, diagnostic).toBe(0);
    expect(diagnostic).toBe("");
    const expected = { packets: [{ size: "42", pos: "0" }], format: { format_name: "qoi_pipe" } };
    expect(JSON.parse(output)).toEqual(expected);
    expect(JSON.parse(evalSyncFfprobe(bytes, args, () => bytes)!)).toEqual(expected);
  } finally { await fs.destroy(); }
});

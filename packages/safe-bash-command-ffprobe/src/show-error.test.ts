import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./index.js";
import { wavAst } from "@poe-code/mp4-ast";
import { encodeWav } from "@poe-code/audio-ast";

// Recorded with FFprobe 9.0.1: AVERROR_INVALIDDATA for these input bytes.
it.each([
  { input: "invalid.bin", content: "not media", args: [] },
  { input: "broken.wav", content: "RIFF\u0004\u0000\u0000\u0000WAVE", args: ["-f", "wav"] },
])("reports invalid input in the requested error section: $input", async ({ input, content, args }) => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, `/${input}`, new TextEncoder().encode(content));
  let stdout = "", stderr = "";
  const result = await createFfprobeCommand().execute({
    command: "ffprobe", ...createCommandArguments(["-v", "error", "-of", "json", "-show_error", ...args, input]),
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
  });
  expect(result.exitCode).toBe(1);
  expect(stderr).not.toBe("");
  expect(stdout).not.toBe("");
  expect(JSON.parse(stdout)).toEqual({ error: { code: -1094995529, string: "Invalid data found when processing input" } });
});

it("discards staged output and closes a failing lazy parser before reporting its error", async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array(1)] });
  const probe = wavAst().probe(bytes);
  await writeFuseFile(fs, "/input.wav", bytes);
  let stdout = "", stderr = "", closed = 0;
  const result = await createFfprobeCommand({ asts: [{ ...wavAst(), async probeRecords() {
    return {
      ...probe,
      streams: { async *[Symbol.asyncIterator]() { yield probe.streams[0]!; throw new Error("malformed stream"); } },
      async close() { closed++; },
    };
  } }] }).execute({
    command: "ffprobe", ...createCommandArguments(["-f", "wav", "-of", "json", "-show_streams", "-show_error", "input.wav"]),
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { expect(closed).toBe(1); stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
  });
  expect(result.exitCode).toBe(1);
  expect(stderr).toContain("malformed stream");
  expect(closed).toBe(1);
  expect(JSON.parse(stdout)).toEqual({ error: { code: -1094995529, string: "Invalid data found when processing input" } });
});

it.each([
  ["json", '{"error":{"code":-2,"string":"No such file or directory"}}'],
  ["compact", "error|code=-2|string=No such file or directory\n"],
  ["xml", '<?xml version="1.0" encoding="UTF-8"?>\n<ffprobe>\n    <error code="-2" string="No such file or directory"/>\n</ffprobe>\n'],
  ["default", "[ERROR]\ncode=-2\nstring=No such file or directory\n[/ERROR]\n"],
  ["csv", "error,-2,No such file or directory\n"],
  ["flat", 'error.code=-2\nerror.string="No such file or directory"\n'],
  ["ini", "# ffprobe output\n\n[error]\ncode=-2\nstring=No such file or directory\n"],
])("reports missing input with the %s writer", async (writer, expected) => {
  let stdout = "", stderr = "";
  const result = await createFfprobeCommand().execute({
    command: "ffprobe", ...createCommandArguments(["-v", "error", "-of", writer, "-show_error", "absent.wav"]),
    cwd: "/", env: {}, fs:createMemoryFuseFileSystem(), signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
  });
  expect(result.exitCode).toBe(1);
  expect(stderr).toContain("absent.wav");
  if (writer === "json") expect(JSON.parse(stdout)).toEqual(JSON.parse(expected));
  else expect(stdout).toBe(expected);
});

 it.each([
   { args: [], limit: undefined, quiet: false },
   { args: ["-show_error"], limit: 1, quiet: false },
   { args: ["-show_error"], limit: undefined, quiet: true },
 ].flatMap(options => [false, true].map(invalid => ({ ...options, invalid }))))("preserves error output controls: %j", async ({ args, limit, quiet, invalid }) => {
   let stdout = "", stderr = "";
   const fs = createMemoryFuseFileSystem();
   if (invalid) await writeFuseFile(fs, "/absent.wav", new TextEncoder().encode("not media"));
   const result = await createFfprobeCommand({ limits: { maxOutputBytes: limit } }).execute({
     command: "ffprobe", ...createCommandArguments(["-v", quiet ? "quiet" : "error", "-of", "json", ...args, "absent.wav"]),
     cwd: "/", env: {}, fs, signal: new AbortController().signal,
     stdin: { async *[Symbol.asyncIterator]() {} },
     stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
     stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
   });
   expect(result.exitCode).toBe(1);
   if (quiet) {
     expect(stderr).toBe("");
     expect(JSON.parse(stdout)).toEqual({ error: invalid
       ? { code: -1094995529, string: "Invalid data found when processing input" }
       : { code: -2, string: "No such file or directory" } });
   } else {
     expect(stdout).toBe("");
     expect(stderr).not.toBe("");
   }
 });

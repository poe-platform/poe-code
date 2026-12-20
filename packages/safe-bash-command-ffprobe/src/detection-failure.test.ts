import { expect, it, onTestFinished, vi } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./index.js";

// FFprobe 5.1.4 rejects this IRCAM byte order under a neutral filename.
const input = Buffer.alloc(1058);
input.set(Buffer.from("0004a36400007a460100000002000000", "hex"));

it.each([
  { writer: "json", args: [], expected: "{\n\n}\n" },
  { writer: "json", args: ["-show_error"], expected: '{\n    "error": {\n        "code": -1094995529,\n        "string": "Invalid data found when processing input"\n    }\n}\n' },
  { writer: "json", args: ["-show_streams", "-show_packets", "-show_frames", "-show_format", "-show_chapters", "-show_programs", "-show_stream_groups"], expected: "{\n\n}\n" },
  { writer: "json=compact=1", args: [], expected: "{\n\n}\n" },
  { writer: "xml", args: [], expected: '<?xml version="1.0" encoding="UTF-8"?>\n<ffprobe>\n</ffprobe>\n' },
  { writer: "ini", args: [], expected: "# ffprobe output\n\n" },
  ...["default", "compact", "csv", "flat"].map(writer => ({ writer, args: [], expected: "" })),
])("finishes the $writer root on detection failure ($args)", async ({ writer, args, expected }) => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.bin", input);
  let stdout = "", stderr = "";
  const result = await createFfprobeCommand().execute({
    command: "ffprobe", ...createCommandArguments(["-v", "error", "-show_entries",
      "stream=codec_name,sample_rate,channels,duration_ts", "-of", writer, ...args, "/in.bin"]),
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
  });
  expect(result.exitCode).toBe(1);
  expect(stderr).toContain("Invalid data found when processing input");
  expect(stdout).toBe(expected);
});

it.each([4, 5])("admits the complete empty JSON root within %i output bytes", async maxOutputBytes => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.bin", input);
  let stdout = "", stderr = "";
  const result = await createFfprobeCommand({ limits: { maxOutputBytes } }).execute({
    command: "ffprobe", ...createCommandArguments(["-of", "json", "/in.bin"]),
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
  });
  expect(result.exitCode).toBe(1);
  expect(stdout).toBe(maxOutputBytes === 5 ? "{\n\n}\n" : "");
  expect(stderr).not.toBe("");
});

it.each(["/in.bin", "-show_program_version"])("does not retry publication after a sink failure: %s", async inputArg => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.bin", input);
  const write = vi.fn(async () => { throw new Error("sink failed"); });
  let stderr = "";
  const result = await createFfprobeCommand().execute({
    command: "ffprobe", ...createCommandArguments(["-of", "json", inputArg]),
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} }, stdout: { write },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
  });
  expect(result.exitCode).toBe(1);
  expect(write).toHaveBeenCalledTimes(1);
  expect(stderr).toContain("sink failed");
});

it.each([
  ["-unknown"],
  ["-f", "unregistered"],
  ["-of", "json=nokey=1"],
])("does not publish a root for argument errors: %j", async (...args) => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.bin", input);
  const write = vi.fn(async () => {});
  const result = await createFfprobeCommand().execute({
    command: "ffprobe", ...createCommandArguments(["-of", "json", ...args, "/in.bin"]),
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} }, stdout: { write },
    stderr: { async write() {} },
  });
  expect(result.exitCode).toBe(1);
  expect(write).not.toHaveBeenCalled();
});

it("preserves cancellation while reading undetectable input", async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  onTestFinished(() => fs.destroy());
  const reason = new Error("stop detection"), write = vi.fn(async () => {});
  await expect(createFfprobeCommand().execute({
    command: "ffprobe", ...createCommandArguments(["-of", "json", "-"]),
    cwd: "/", env: {}, fs, signal: controller.signal,
    stdin: { async *[Symbol.asyncIterator]() { controller.abort(reason); yield input; } },
    stdout: { write }, stderr: { write },
  })).rejects.toBe(reason);
  expect(write).not.toHaveBeenCalled();
});

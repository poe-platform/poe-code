import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { encodeWav } from "@poe-code/audio-ast";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./index.js";
import { evalSyncFfprobe } from "./media.js";

// FFmpeg's documented log thresholds: https://ffmpeg.org/ffprobe.html#Generic-options
// Error diagnostics have severity 16; logging never changes -show_error or status.
it.each([
  ["quiet", false], ["-8", false], ["panic", false], ["fatal", false], ["15", false],
  ["error", true], ["16", true], ["warning", true], ["info", true],
  ["verbose", true], ["debug", true], ["trace", true], ["repeat+fatal", false],
])("applies the %s threshold without hiding the error report", async (level, visible) => {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(["-loglevel", String(level), "-show_error", "-of", "json", "/absent.wav"]),
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { yield new Uint8Array(); throw new Error("unexpected stdin read"); } },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    expect(result.exitCode).toBe(1);
    expect(JSON.parse(stdout)).toEqual({ error: { code: -2, string: "No such file or directory" } });
    expect(stderr.length > 0).toBe(visible);
  } finally { await fs.destroy(); }
});

it.each([
  [["-v", "quiet", "-loglevel", "error"], true, false],
  [["-loglevel", "error", "-v", "quiet"], false, false],
  [["-v", "level+error"], true, true],
  [["-v", "level+error", "-loglevel", "-level"], true, false],
  [["-v", "fatal", "-loglevel", "+level"], false, false],
] as const)("honors repeated log options %j", async (args, visible, labelled) => {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments([...args, "/absent.wav"]),
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} }, stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    expect(result.exitCode).toBe(1);
    expect(stderr.length > 0).toBe(visible);
    expect(stderr.includes("[error]")).toBe(labelled);
  } finally { await fs.destroy(); }
});

it.each(["fatal", "48", "repeat+level+error"])("accepts %s for the automatic audio reader", async level => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.wav", encodeWav({ sampleRate: 8000, channels: [new Float64Array(1)] }));
  let stdout = "", stderr = "";
  try {
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(["-hide_banner", "-v", level, "-show_entries", "format=format_name", "-of", "json", "/input.wav"]),
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    expect(result.exitCode).toBe(0);
    if (level === "48") expect(stderr).toContain("Input #0, wav, from '/input.wav':\n");
    else expect(stderr).toBe("");
    expect(JSON.parse(stdout)).toEqual({ format: { format_name: "wav" } });
  } finally { await fs.destroy(); }
});

it.each(["unknown", "", "16junk", "0x10", "16.5"])("rejects invalid log level %j before input access", async level => {
  const fs = createMemoryFuseFileSystem();
  const lookup = vi.spyOn(fs, "lookup");
  let stdout = "", stderr = "";
  try {
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(["-v", level, "/absent.wav"]),
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    expect(result.exitCode).toBe(1);
    expect(stdout).toBe("");
    expect(stderr).toContain("Invalid log level");
    expect(lookup).not.toHaveBeenCalled();
  } finally { await fs.destroy(); }
});


it("validates logging before synchronous discovery or input access", () => {
  const read = vi.fn();
  expect(evalSyncFfprobe(undefined, ["-v", "invalid", "-codecs"], read)).toBeUndefined();
  expect(evalSyncFfprobe(undefined, ["-v", "invalid", "/input.wav"], read)).toBeUndefined();
  expect(evalSyncFfprobe(undefined, ["-v", "quiet", "-decoders"], read)).toContain("Decoders:");
  expect(read).not.toHaveBeenCalled();
});

import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import fixture from "./fixtures/wav-input-summary.json" with { type: "json" };

const banner = "ffprobe version 7.1-safe-bash Safe Bash portable media runtime\n";

it.each([
  [["-hide_banner", "-v", "info"], fixture.stderr],
  [["-hide_banner", "-loglevel", "info"], fixture.stderr],
  [["-loglevel", "info"], banner + fixture.stderr],
  [["-hide_banner", "-v", "warning"], ""],
  [["-hide_banner", "-v", "error"], ""],
  [["-hide_banner", "-v", "quiet"], ""],
  [[], ""],
] as const)("reports the WAV input at explicit info level: %j", async (args, expected) => {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    await writeFuseFile(fs, "/in.wav", Buffer.from(fixture.wavHex, "hex"));
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments([...args, "-show_entries", "stream=codec_name,sample_rate,channels", "in.wav"]),
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    expect({ exitCode: result.exitCode, stdout, stderr }).toEqual({ exitCode: 0, stdout: fixture.stdout, stderr: expected });
  } finally { await fs.destroy(); }
});

it("defers explicit info summaries from the stdout-only evaluator even with hide_banner", () => {
  const read = vi.fn();
  expect(evalSyncFfprobe(undefined, ["-hide_banner", "-v", "info", "in.wav"], read)).toBeUndefined();
  expect(read).not.toHaveBeenCalled();
});

it.each([fixture.stderr.length - 1, fixture.stderr.length + fixture.stdout.length - 1,
  fixture.stderr.length + fixture.stdout.length])("shares the %i-byte output budget with stdout", async maxOutputBytes => {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    await writeFuseFile(fs, "/in.wav", Buffer.from(fixture.wavHex, "hex"));
    const result = await createFfprobeCommand({ limits: { maxOutputBytes } }).execute({
      command: "ffprobe", ...createCommandArguments(["-hide_banner", "-v", "info", "-show_entries", "stream=codec_name,sample_rate,channels", "in.wav"]),
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    const fits = maxOutputBytes === fixture.stderr.length + fixture.stdout.length;
    expect(result.exitCode).toBe(fits ? 0 : 1);
    expect(stdout).toBe(fits ? fixture.stdout : "");
    expect(stderr.startsWith(fixture.stderr)).toBe(maxOutputBytes >= fixture.stderr.length);
    if (!fits) expect(stderr).toContain("maxOutputBytes");
  } finally { await fs.destroy(); }
});

it.each(["resume", "cancel", "broken pipe"])("awaits the summary sink before stdout: %s", async outcome => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  let enter!: () => void, release!: () => void, reject!: (error: Error) => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const drain = new Promise<void>((resolve, rejectDrain) => { release = resolve; reject = rejectDrain; });
  const failure = outcome === "cancel" ? new DOMException("cancelled summary", "AbortError")
    : Object.assign(new Error("broken summary pipe"), { code: "EPIPE" });
  const stdout = vi.fn();
  try {
    await writeFuseFile(fs, "/in.wav", Buffer.from(fixture.wavHex, "hex"));
    const execution = createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(["-hide_banner", "-v", "info", "-show_entries", "stream=codec_name", "in.wav"]),
      cwd: "/", env: {}, fs, signal: controller.signal,
      stdin: { async *[Symbol.asyncIterator]() {} }, stdout: { write: stdout },
      stderr: { async write() { enter(); await drain; } },
    });
    const result = Promise.resolve(execution).then(value => value, error => error);
    await entered;
    expect(stdout).not.toHaveBeenCalled();
    if (outcome === "cancel") controller.abort(failure);
    if (outcome === "broken pipe") reject(failure);
    else release();
    if (outcome === "resume") {
      expect((await result).exitCode).toBe(0);
      expect(stdout).toHaveBeenCalled();
    } else {
      expect(await result).toBe(failure);
      expect(stdout).not.toHaveBeenCalled();
    }
  } finally { release(); await fs.destroy(); }
});

it("reads no additional WAV sample bytes for the summary and releases its memory", async () => {
  const reads: [number, number][][] = [];
  const peaks: number[] = [];
  for (const level of ["warning", "info"]) {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.wav", Buffer.from(fixture.wavHex, "hex"));
      const spans: [number, number][] = [];
      reads.push(spans);
      const read = fs.read.bind(fs);
      vi.spyOn(fs, "read").mockImplementation(async (...args) => {
        spans.push([Number(args[2]), Number(args[3])]);
        return read(...args);
      });
      const result = await createFfprobeCommand({
        limits: { maxMemoryBytes: 64 * 1024, maxOutputBytes: 1024 },
        onMetrics(stats) { expect(stats.currentMemoryBytes).toBe(0); peaks.push(stats.peakMemoryBytes); },
      }).execute({
        command: "ffprobe", ...createCommandArguments(["-hide_banner", "-v", level, "-show_entries", "stream=codec_name:format_tags", "in.wav"]),
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} }, stdout: { async write() {} }, stderr: { async write() {} },
      });
      expect(result.exitCode).toBe(0);
    } finally { await fs.destroy(); }
  }
  // INFO metadata may be replayed for stderr; the PCM data begins at byte 78.
  expect(reads[1]!.filter(([offset]) => offset >= 78)).toEqual(reads[0]!.filter(([offset]) => offset >= 78));
  expect(peaks[1]).toBeGreaterThan(peaks[0]!);
});

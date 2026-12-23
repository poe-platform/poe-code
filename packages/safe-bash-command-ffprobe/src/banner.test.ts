import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { encodeWav } from "@poe-code/audio-ast";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

const banner = "ffprobe version 7.1-safe-bash Safe Bash portable media runtime\n";
const summary = "Input #0, wav, from '/in':\n  Duration: 00:00:00.10, bitrate: 131 kb/s\n  Stream #0:0: Audio: pcm_s16le ([1][0][0][0] / 0x0001), 8000 Hz, 1 channels, s16, 128 kb/s\n";
const report = "[FORMAT]\nduration=0.100000\n[/FORMAT]\n";

it.each([
  [["-v", "info"], banner + summary],
  [["-v", "info", "-hide_banner"], summary],
  [["-hide_banner", "-loglevel", "info"], summary],
  [["-v", "warning"], ""],
  [["-v", "error"], ""],
  [["-v", "info", "-loglevel", "warning"], ""],
  [["-v", "warning", "-loglevel", "32"], banner + summary],
  [["-v", "level+info"], `[info] ${banner}${summary.split("\n").filter(Boolean).map(line => `[info] ${line}\n`).join("")}`],
  [[], ""],
] as const)("honors startup banner switches %j without changing the WAV report", async (args, expected) => {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    await writeFuseFile(fs, "/in", encodeWav({ sampleRate: 8000, channels: [new Float64Array(800)] }));
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments([...args, "-show_entries", "format=duration", "/in"]),
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    expect({ exitCode: result.exitCode, stdout, stderr }).toEqual({ exitCode: 0, stdout: report, stderr: expected });
  } finally { await fs.destroy(); }
});

it.each([false, true])("preserves input errors with hide_banner=%s", async hidden => {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(["-v", "info", ...(hidden ? ["-hide_banner"] : []), "/absent.wav"]),
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} }, stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    expect(result.exitCode).toBe(1);
    expect(stderr.startsWith(banner)).toBe(!hidden);
    expect(stderr).toContain("ffprobe: ");
    expect(stderr).toContain("ENOENT");
  } finally { await fs.destroy(); }
});

it("defers banner output from the stdout-only synchronous evaluator", () => {
  const read = vi.fn();
  expect(evalSyncFfprobe(undefined, ["-v", "info", "/in"], read)).toBeUndefined();
  expect(read).not.toHaveBeenCalled();
});

it.each([banner.length - 1, banner.length + summary.length + report.length - 1, banner.length + summary.length + report.length])(
  "accounts for the banner within a %i-byte output limit", async maxOutputBytes => {
    const fs = createMemoryFuseFileSystem();
    let stdout = "", stderr = "";
    try {
      await writeFuseFile(fs, "/in", encodeWav({ sampleRate: 8000, channels: [new Float64Array(800)] }));
      const result = await createFfprobeCommand({ limits: { maxOutputBytes } }).execute({
        command: "ffprobe", ...createCommandArguments(["-v", "info", "-show_entries", "format=duration", "/in"]),
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      const fits = maxOutputBytes === banner.length + summary.length + report.length;
      expect(result.exitCode).toBe(fits ? 0 : 1);
      expect(stdout).toBe(fits ? report : "");
      expect(stderr.startsWith(banner)).toBe(maxOutputBytes >= banner.length);
      if (!fits) expect(stderr).toContain("maxOutputBytes");
    } finally { await fs.destroy(); }
  }
);

it.each(["resume", "cancel", "broken pipe"])("awaits the banner sink before input access: %s", async outcome => {
  const fs = createMemoryFuseFileSystem();
  const lookup = vi.spyOn(fs, "lookup");
  const controller = new AbortController();
  let enter!: () => void, release!: () => void, reject!: (error: Error) => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const drain = new Promise<void>((resolve, rejectDrain) => { release = resolve; reject = rejectDrain; });
  const failure = outcome === "cancel" ? new DOMException("cancelled banner", "AbortError")
    : Object.assign(new Error("broken banner pipe"), { code: "EPIPE" });
  const stdout = vi.fn();
  try {
    const execution = createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(["-v", "info", "/absent.wav"]),
      cwd: "/", env: {}, fs, signal: controller.signal,
      stdin: { async *[Symbol.asyncIterator]() {} }, stdout: { write: stdout },
      stderr: { async write(bytes) {
        if (new TextDecoder().decode(bytes) === banner) { enter(); await drain; }
      } },
    });
    const result = Promise.resolve(execution).then(value => value, error => error);
    await entered;
    expect(lookup).not.toHaveBeenCalled();
    expect(stdout).not.toHaveBeenCalled();
    if (outcome === "cancel") controller.abort(failure);
    if (outcome === "broken pipe") reject(failure);
    else release();
    if (outcome === "resume") {
      expect((await result).exitCode).toBe(1);
      expect(lookup).toHaveBeenCalled();
    } else {
      expect(await result).toBe(failure);
      expect(lookup).not.toHaveBeenCalled();
    }
  } finally { release(); await fs.destroy(); }
});

import { describe, expect, it, vi } from "vitest";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";

function fixture(action: string, environment?: string) {
  const stdout = vi.fn(async (_bytes: Uint8Array) => {});
  const stderr = vi.fn(async (_bytes: Uint8Array) => {});
  const accessAudio = vi.fn(() => { throw new Error("Help must not access audio"); });
  const context = {
    args: [action], cwd: "/", env: environment === undefined ? {} : { SOX_OPTS: environment },
    signal: new AbortController().signal,
    get fs() { return accessAudio(); },
    get stdin() { return accessAudio(); },
    stdout: { write: stdout }, stderr: { write: stderr }
  } as unknown as CommandContext;
  return { context, stdout, stderr, accessAudio };
}

// Recorded SoX 14.4.2 selects the environment's named help before each explicit
// action below. Retain Safe Bash's successful help status and supported WAV text.
const defaults = [
  { environment: "--help-effect trim", text: "trim {position}\n" },
  {
    environment: "--help-format wav",
    text: "Format: wav\nDescription: Microsoft WAV (RIFF WAVE)\nReads: yes\nWrites: yes\nSupported PCM encodings:\n  8-bit unsigned integer PCM\n  16-, 24-, 32-bit signed integer PCM\n  32-, 64-bit floating-point PCM\n"
  }
];

describe.each(["-h", "--help", "--version"])("SOX_OPTS before %s", action => {
  it.each(defaults)("selects $environment without accessing audio", async ({ environment, text }) => {
    const { context, stdout, stderr, accessAudio } = fixture(action, environment);
    expect(await createSoxCommand().execute(context)).toEqual({ exitCode: 0 });
    expect(stdout).toHaveBeenCalledExactlyOnceWith(new TextEncoder().encode(text));
    expect(stderr).not.toHaveBeenCalled();
    expect(accessAudio).not.toHaveBeenCalled();
  });

  describe.each(defaults)("bounds $environment", ({ environment }) => {
    it.each([
      { limits: { maxInputBytes: 1 }, error: "Input byte limit exceeded" },
      { limits: { maxWorkSamples: 1 }, error: "Audio work limit exceeded" }
    ])("rejects $error before output or audio access", async ({ limits, error }) => {
      const { context, stdout, stderr, accessAudio } = fixture(action, environment);
      expect(await createSoxCommand({ limits }).execute(context)).toEqual({ exitCode: 1 });
      expect(stdout).not.toHaveBeenCalled();
      expect(stderr).toHaveBeenCalledExactlyOnceWith(new TextEncoder().encode(`sox: ${error}\n`));
      expect(accessAudio).not.toHaveBeenCalled();
    });
  });

  it.each([undefined, "", "--no-clobber"])("preserves the explicit action with SOX_OPTS=%s", async environment => {
    const { context, stdout, stderr, accessAudio } = fixture(action, environment);
    expect(await createSoxCommand().execute(context)).toEqual({ exitCode: 0 });
    expect(stdout).toHaveBeenCalledOnce();
    expect(new TextDecoder().decode(stdout.mock.calls[0]![0])).toContain(
      action === "--version" ? "sox: SoX 14.4.2-compatible subset (Safe Bash)\n" : "Usage: sox "
    );
    expect(stderr).not.toHaveBeenCalled();
    expect(accessAudio).not.toHaveBeenCalled();
  });
});

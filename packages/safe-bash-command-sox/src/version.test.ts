import { expect, it, vi } from "vitest";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";

it.each([
  { args: ["--version"] },
  { args: ["--version", "missing.wav", "output.wav"] },
  { args: ["--version", "-", "-"] },
  { args: ["--version", "--info"] },
  { args: ["-D", "--version"] },
  { args: ["/in.wav", "--version"] },
  { args: ["-t", "wav", "-", "--version"] },
  { args: ["in.wav", "-b", "24", "out.wav", "--version", "--info"] },
  { args: ["--comment-file", "missing.txt", "--effects-file", "missing.fx", "--version"] },
  { args: ["-D", "in.wav", "out.wav"], options: "--version" },
  { args: ["-D", "in.wav", "out.wav"], options: "-q --version" },
  { args: ["in.wav", "--version"], options: "-D" }
])(
  "reports the compatibility version without accessing audio ($args, SOX_OPTS=$options)",
  async ({ args, options }) => {
    const stdout = vi.fn(async (_bytes: Uint8Array) => {});
    const stderr = vi.fn(async (_bytes: Uint8Array) => {});
    const accessInput = vi.fn(() => {
      throw new Error("Version must not access audio");
    });
    const context = {
      args,
      cwd: "/",
      env: options === undefined ? {} : { SOX_OPTS: options },
      signal: new AbortController().signal,
      get fs() { return accessInput(); },
      get stdin() { return accessInput(); },
      stdout: { write: stdout },
      stderr: { write: stderr }
    } as unknown as CommandContext;

    expect(await createSoxCommand().execute(context)).toEqual({ exitCode: 0 });
    expect(Buffer.concat(stdout.mock.calls.map(([bytes]) => bytes)).toString()).toBe(
      "sox: SoX 14.4.2-compatible subset (Safe Bash)\n"
    );
    expect(stdout).toHaveBeenCalledOnce();
    expect(stderr).not.toHaveBeenCalled();
    expect(accessInput).not.toHaveBeenCalled();
  }
);

it.each([
  { args: ["--", "--version"], error: "Unknown option --" },
  { args: ["-r", "--version"], error: "Invalid -r: --version" },
  { args: ["--comment", "--version"], error: "Format options require a file" },
  { args: ["trim", "--version"], error: "Expected input and output files" },
  { args: ["--invalid", "--version"], error: "Unknown option --invalid" },
  { args: ["-D", "--version=extra"], error: "Unknown option --version=extra" }
])("keeps parser position and earlier errors for $args", async ({ args, error }) => {
  const stdout = vi.fn(async (_bytes: Uint8Array) => {});
  const stderr = vi.fn(async (_bytes: Uint8Array) => {});
  const context = {
    args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdout: { write: stdout }, stderr: { write: stderr }
  } as unknown as CommandContext;

  expect(await createSoxCommand().execute(context)).toEqual({ exitCode: 1 });
  expect(stdout).not.toHaveBeenCalled();
  expect(Buffer.concat(stderr.mock.calls.map(([bytes]) => bytes)).toString()).toBe(`sox: ${error}\n`);
});

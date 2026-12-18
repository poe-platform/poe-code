import { expect, it, vi } from "vitest";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";

it.each([[], ["missing.wav", "output.wav"], ["-", "-"]].map(operands => ({ operands })))(
  "reports the compatibility version without accessing audio ($operands)",
  async ({ operands }) => {
    const stdout = vi.fn(async (_bytes: Uint8Array) => {});
    const stderr = vi.fn(async (_bytes: Uint8Array) => {});
    const accessInput = vi.fn(() => {
      throw new Error("Version must not access audio");
    });
    const context = {
      args: ["--version", ...operands],
      cwd: "/",
      env: {},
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

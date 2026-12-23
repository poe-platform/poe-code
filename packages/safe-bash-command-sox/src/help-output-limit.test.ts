import { describe, expect, it, vi } from "vitest";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";

const cases = [
  { args: ["-h"], text: "Usage: sox " },
  { args: ["--help"], text: "Usage: sox " },
  { args: ["--version"], text: "sox: SoX 14.4.2-compatible subset (Safe Bash)\n" },
  // Recorded SoX 14.4.2 syntax, as exposed by the supported subset.
  { args: ["--help-effect", "trim"], text: "trim {position}\n" },
  { args: ["--help-effect", "all"], text: "trim {position}\n" },
  { args: ["--help-effect=all"], text: "speed factor[c]\n" }
];

function outputContext(args: string[], signal = new AbortController().signal) {
  const stdout = vi.fn(async (_bytes: Uint8Array) => {});
  const stderr = vi.fn(async (_bytes: Uint8Array) => {});
  const accessInput = vi.fn(() => {
    throw new Error("Help and version must not access audio");
  });
  const context = {
    args, cwd: "/", env: {}, signal,
    get fs() { return accessInput(); },
    get stdin() { return accessInput(); },
    stdout: { write: stdout }, stderr: { write: stderr }
  } as unknown as CommandContext;
  return { context, stdout, stderr, accessInput };
}

describe.each(cases)("text output for $args", ({ args, text }) => {
  it("admits the entire encoded output before the first write", async () => {
    const original = outputContext(args);
    expect(await createSoxCommand().execute(original.context)).toEqual({ exitCode: 0 });
    expect(original.stdout).toHaveBeenCalledOnce();
    expect(original.stderr).not.toHaveBeenCalled();
    expect(original.accessInput).not.toHaveBeenCalled();
    const bytes = original.stdout.mock.calls[0]![0];
    expect(new TextDecoder().decode(bytes)).toContain(text);

    for (const maxOutputBytes of [1, bytes.length - 1, bytes.length]) {
      const bounded = outputContext(args);
      const result = await createSoxCommand({ limits: { maxOutputBytes } }).execute(bounded.context);
      expect(bounded.accessInput).not.toHaveBeenCalled();
      if (maxOutputBytes < bytes.length) {
        expect(result).toEqual({ exitCode: 1 });
        expect(bounded.stdout).not.toHaveBeenCalled();
        expect(bounded.stderr).toHaveBeenCalledExactlyOnceWith(
          new TextEncoder().encode("sox: Output byte limit exceeded\n")
        );
      } else {
        expect(result).toEqual({ exitCode: 0 });
        expect(bounded.stdout).toHaveBeenCalledExactlyOnceWith(bytes);
        expect(bounded.stderr).not.toHaveBeenCalled();
      }
    }
  });

  it("preserves cancellation without writing or accessing audio", async () => {
    const reason = new Error("cancel text output");
    const aborted = outputContext(args, AbortSignal.abort(reason));
    await expect(createSoxCommand({ limits: { maxOutputBytes: 1 } }).execute(aborted.context))
      .rejects.toBe(reason);
    expect(aborted.stdout).not.toHaveBeenCalled();
    expect(aborted.stderr).not.toHaveBeenCalled();
    expect(aborted.accessInput).not.toHaveBeenCalled();
  });
});

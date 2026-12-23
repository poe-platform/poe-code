import { expect, it, vi } from "vitest";
import type { CommandContext } from "safe-bash-contracts";
import reference from "./help-formats-reference.json" with { type: "json" };
import { createSoxCommand } from "./index.js";

function fixture(args: string[], signal = new AbortController().signal) {
  const stdout = vi.fn(async (_bytes: Uint8Array) => {});
  const stderr = vi.fn(async (_bytes: Uint8Array) => {});
  const accessInput = vi.fn(() => { throw new Error("Help must not access audio"); });
  const context = {
    args, cwd: "/", env: {}, signal,
    get fs() { return accessInput(); },
    get stdin() { return accessInput(); },
    stdout: { write: stdout }, stderr: { write: stderr }
  } as unknown as CommandContext;
  return { context, stdout, stderr, accessInput };
}

it.each(reference.formats)("describes the implemented $name capabilities using recorded controls", async ({ name, stdout: native }) => {
  // The FLAC encoder writes 16 or 24 bits, even when the input has 8 bits.
  const expected = name === "flac" ? native.replace("   8-bit FLAC (8-bit precision)\n", "") : native;
  for (const args of [["--help-format", name], [`--help-format=${name}`], [`--help-format=${name.toUpperCase()}`]]) {
    const { context, stdout, stderr, accessInput } = fixture(args);
    expect(await createSoxCommand().execute(context)).toEqual({ exitCode: 0 });
    expect(stdout).toHaveBeenCalledExactlyOnceWith(new TextEncoder().encode(expected));
    expect(stderr).not.toHaveBeenCalled();
    expect(accessInput).not.toHaveBeenCalled();
  }
});

it.each(["vorbis", "aif", "snd"])("resolves the advertised %s alias", async (name) => {
  const canonical = { vorbis: "ogg", aif: "aiff", snd: "au" }[name];
  const { context, stdout } = fixture(["--help-format", name]);
  expect(await createSoxCommand().execute(context)).toEqual({ exitCode: 0 });
  expect(stdout).toHaveBeenCalledExactlyOnceWith(new TextEncoder().encode(
    reference.formats.find(format => format.name === canonical)!.stdout
  ));
});

it.each(["mp3", "unknown", "constructor", "__proto__"])("does not claim help capabilities for %s", async (name) => {
  const { context, stdout, stderr, accessInput } = fixture(["--help-format", name]);
  expect(await createSoxCommand().execute(context)).toEqual({ exitCode: 1 });
  expect(stdout).not.toHaveBeenCalled();
  expect(stderr).toHaveBeenCalledExactlyOnceWith(new TextEncoder().encode(`sox: Format help is unavailable for ${name}\n`));
  expect(accessInput).not.toHaveBeenCalled();
});

it("admits raw help bytes before writing and preserves cancellation", async () => {
  const expected = new TextEncoder().encode(reference.formats.find(format => format.name === "raw")!.stdout);
  for (const maxOutputBytes of [expected.length - 1, expected.length]) {
    const { context, stdout, accessInput } = fixture(["--help-format", "raw"]);
    expect(await createSoxCommand({ limits: { maxOutputBytes } }).execute(context))
      .toEqual({ exitCode: maxOutputBytes === expected.length ? 0 : 1 });
    expect(stdout).toHaveBeenCalledTimes(maxOutputBytes === expected.length ? 1 : 0);
    expect(accessInput).not.toHaveBeenCalled();
  }
  const reason = new Error("cancel format help");
  const { context, stdout, stderr, accessInput } = fixture(["--help-format=raw"], AbortSignal.abort(reason));
  await expect(createSoxCommand().execute(context)).rejects.toBe(reason);
  expect(stdout).not.toHaveBeenCalled();
  expect(stderr).not.toHaveBeenCalled();
  expect(accessInput).not.toHaveBeenCalled();
});

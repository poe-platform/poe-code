import { expect, it, onTestFinished, vi } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import { parseOptionalFields } from "./optional-fields.js";
import fixture from "./fixtures/optional-field-alias.json" with { type: "json" };

// FFprobe 7.0.2 (libav.js 6.0.7.0.2), recorded without running native tools in tests.
const bytes = Buffer.from(fixture.inputHex, "hex");

for (const mode of ["true", "false", "yes", "no", "on", "off"]) {
  it(`rejects unsupported optional-field boolean ${mode} before reading input`, async () => {
    const args = [...fixture.args];
    args[args.indexOf("-show_optional_fields") + 1] = mode;
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.wav", bytes);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand({ limits: fixture.limits }).execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { [Symbol.asyncIterator]() { throw new Error("must not read input"); } },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode).toBe(fixture.reference.exitCode);
    expect(Buffer.from(stdout).toString("hex")).toBe(fixture.reference.hex);
    expect(stderr).toContain(`Expected number for show_optional_fields but found: ${mode}`);
    const readFile = vi.fn(() => bytes);
    expect(evalSyncFfprobe(undefined, args, readFile)).toBeUndefined();
    expect(readFile).not.toHaveBeenCalled();
    expect(() => parseOptionalFields(mode)).toThrow(`Expected number for show_optional_fields but found: ${mode}`);
  });
}

it.each([
  ["auto", "auto"], ["always", "always"], ["never", "never"],
  ["-1", "auto"], ["1", "always"], ["0", "never"]
])("preserves optional-field mode %s", (value, expected) => {
  expect(parseOptionalFields(value)).toBe(expected);
});

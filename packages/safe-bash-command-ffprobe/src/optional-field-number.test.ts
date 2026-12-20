import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import { parseOptionalFields } from "./optional-fields.js";
import fixture from "./fixtures/optional-field-number.json" with { type: "json" };

// FFprobe 7.0.2 (libav.js 6.0.7.0.2), recorded without invoking native tools in tests.
const bytes = Buffer.from(fixture.inputHex, "hex");
const expected = JSON.parse(Buffer.from(fixture.referenceHex, "hex").toString());

for (const [value, mode] of [
  ["+1", "always"], ["1.0", "always"], ["0.0", "never"],
  ["-1.0", "auto"], ["1e0", "always"], ["-0", "never"]
] as const) {
  it(`accepts integral numeric optional-field value ${value} in async and sync probing`, async () => {
    const args = [...fixture.args];
    args[args.indexOf("-show_optional_fields") + 1] = value;
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.wav", bytes);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand({ limits: fixture.limits }).execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { [Symbol.asyncIterator]() { throw new Error("must read the mounted file"); } },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, stderr).toBe(0);
    expect(stderr).toBe("");
    const canonicalArgs = [...args];
    canonicalArgs[canonicalArgs.indexOf("-show_optional_fields") + 1] = String(Number(value));
    const canonical = JSON.parse(evalSyncFfprobe(undefined, canonicalArgs, () => bytes)!);
    if (mode === "always") expect(canonical).toEqual(expected);
    expect(JSON.parse(stdout)).toEqual(canonical);
    expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(canonical);
    expect(parseOptionalFields(value)).toBe(mode);
  });
}

it.each(["2", "-2", "0.5", "1.5", "nonsense", "1garbage", "", " ", "NaN", "Infinity"])(
  "rejects invalid optional-field value %j", value => {
    expect(() => parseOptionalFields(value)).toThrow(`Expected number for show_optional_fields but found: ${value}`);
  }
);

import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import { parseOptionalFields } from "./optional-fields.js";
import fixture from "./fixtures/optional-field-case.json" with { type: "json" };

// FFprobe 7.0.2 (libav.js 6.0.7.0.2), recorded without invoking native tools in tests.
const bytes = Buffer.from(fixture.inputHex, "hex");

for (const mode of ["Always", "NEVER", "AUTO"]) {
  const expected = mode === "NEVER"
    ? { frames: [{ pts: 0, best_effort_timestamp: 0, duration: 512, nb_samples: 512 }] }
    : JSON.parse(Buffer.from(fixture.referenceHex, "hex").toString());
  const args = [...fixture.args];
  args[args.indexOf("-show_optional_fields") + 1] = mode;

  it(`accepts ${mode} in asynchronous probing`, async () => {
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
    expect(JSON.parse(stdout)).toEqual(expected);
  });

  it(`accepts ${mode} in synchronous probing with its original optional-field policy`, () => {
    expect(parseOptionalFields(mode)).toBe(mode.toLowerCase());
    expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
  });
}

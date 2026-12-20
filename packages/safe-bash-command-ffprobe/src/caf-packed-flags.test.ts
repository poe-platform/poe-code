import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import fixtures from "./fixtures/caf-packed-flags.json" with { type: "json" };

// Recorded FFprobe 5.1.4 WASM results: packed LPCM and identical unpacked controls.
for (const { name, inputHex, expected } of fixtures) for (const explicit of [false, true]) {
  it(`probes CAF LPCM ${name} with ${explicit ? "explicit format" : "automatic detection"}`, async () => {
    const bytes = Buffer.from(inputHex, "hex");
    const args = ["-v", "error", ...(explicit ? ["-f", "caf"] : []), "-show_entries",
      "stream=codec_name,bits_per_sample,sample_rate,channels,duration_ts", "-of", "json", "/in.caf"];
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/in.caf", bytes);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand({ limits: {
      maxInputBytes: bytes.length, maxOutputBytes: 8192, maxMemoryBytes: 8388608, maxCpuMs: 1000
    } }).execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, stderr).toBe(0);
    expect(stderr).toBe("");
    expect(JSON.parse(stdout)).toEqual(expected);
  });
}

it("accepts packed CAF through the synchronous API", () => {
  const { inputHex, expected } = fixtures.find(fixture => fixture.name === "16/12")!;
  const args = ["-show_entries", "stream=codec_name,bits_per_sample,sample_rate,channels,duration_ts", "-of", "json", "/in.caf"];
  expect(JSON.parse(evalSyncFfprobe(undefined, args, () => Buffer.from(inputHex, "hex"))!)).toEqual(expected);
});

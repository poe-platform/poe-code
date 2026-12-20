import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import fixture from "./fixtures/aiff-cover.json" with { type: "json" };

// Recorded FFprobe projections: 100 PCM16 samples and an ID3v2.3 front cover.
const input = Buffer.from(fixture.inputHex, "hex");
for (const afterSound of [false, true]) for (const explicit of [false, true]) {
  it(`enumerates the AIFF JPEG cover, ID3 after SSND=${afterSound}, forced format=${explicit}`, async ({ onTestFinished }) => {
    const bytes = afterSound
      ? Buffer.concat([input.subarray(0, 38), input.subarray(374), input.subarray(38, 374)]) : input;
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.aiff", bytes);
    for (const projection of fixture.projections) {
      const args = ["-v", "error", "-select_streams", "v", ...(explicit ? ["-f", "aiff"] : []),
        ...projection.args, "/in.aiff"];
      let output = "", stderr = "";
      const result = await createFfprobeCommand({ limits: {
        maxInputBytes: bytes.length, maxOutputBytes: 8192, maxMemoryBytes: 8388608, maxCpuMs: 1000
      } }).execute({
        command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, stderr).toBe(0);
      expect(JSON.parse(output)).toEqual(projection.expected);
      expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(projection.expected);
    }
  });
}

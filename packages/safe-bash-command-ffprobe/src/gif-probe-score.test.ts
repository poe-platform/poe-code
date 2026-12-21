import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import fixtures from "./fixtures/gif-probe-score.json" with { type: "json" };

// Recorded FFprobe 7.0.2 format rows. Explicit demuxing does not probe the format.
for (const fixture of fixtures) for (const explicit of [false, true]) {
  it(`reports the GIF probe score for ${fixture.name}, explicit=${explicit}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/clip.gif", Buffer.from(fixture.hex, "hex"));
      const args = ["-v", "error", ...(explicit ? ["-f", "gif"] : []),
        "-show_entries", "format=duration,bit_rate,start_time,probe_score,size", "-of", "json", "/clip.gif"];
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand({ limits: {
        maxInputBytes: 32768, maxOutputBytes: 1024, maxMemoryBytes: 8388608, maxCpuMs: 1000, maxFrames: 12
      } }).execute({
        command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, stderr).toBe(0);
      expect(stderr).toBe("");
      expect(JSON.parse(stdout)).toEqual({ format: { ...fixture.format, probe_score: explicit ? 0 : 100 } });
    } finally { await fs.destroy(); }
  });
}

it("preserves the forced GIF score in synchronous probing", () => {
  const result = evalSyncFfprobe(undefined,
    ["-f", "gif", "-show_entries", "format=probe_score", "-of", "json", "/clip.gif"],
    () => Buffer.from(fixtures[0]!.hex, "hex"));
  expect(result).toBeDefined();
  expect(JSON.parse(result!)).toEqual({ format: { probe_score: 0 } });
});

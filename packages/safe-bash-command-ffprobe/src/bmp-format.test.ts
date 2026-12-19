import { describe, expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import cases from "./fixtures/bmp-format.json" with { type: "json" };

// Recorded FFprobe WASM 5.1.4: 3x2 BMPs, indexed/24-bit/32-bit, both scanline orders.
describe.each(cases)("BMP format: $name", ({ inputHex, expected }) => {
  const bytes = Buffer.from(inputHex, "hex");

  it.each(["auto", "bmp_pipe", "image2"])("reports the %s demuxer", async format => {
    const args = ["-v", "error", ...(format === "auto" ? [] : ["-f", format]),
      "-show_entries", "format=format_name,format_long_name", "-of", "json", "/in.bmp"];
    const selectedOutput = format === "image2"
      ? { format: { format_name: "image2", format_long_name: "image2 sequence" } }
      : expected;
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.bmp", bytes);
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, stderr).toBe(0);
      expect(stderr).toBe("");
      expect(JSON.parse(stdout)).toEqual(selectedOutput);
      expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(selectedOutput);
    } finally { await fs.destroy(); }
  });
});

it.each(["auto", "bmp_pipe"])("retains input/output limits and cancellation for %s BMP", async format => {
  const bytes = Buffer.from(cases[2]!.inputHex, "hex");
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.bmp", bytes);
    const args = [...(format === "auto" ? [] : ["-f", format]), "-show_format", "-of", "json", "/in.bmp"];
    for (const limit of ["maxInputBytes", "maxOutputBytes"] as const) {
      let stdout = "", stderr = "";
      const context = {
        command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk: Uint8Array) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk: Uint8Array) { stderr += new TextDecoder().decode(chunk); } }
      };
      const command = createFfprobeCommand({ limits: { [limit]: 1 } });
      const result = await command.execute(context);
      expect(result.exitCode).toBe(1);
      expect(stderr).toContain(limit === "maxInputBytes" && format === "bmp_pipe" ? "EFBIG" : limit);
      expect(stdout).toBe("");
      await expect(command.execute({ ...context, signal: AbortSignal.abort() })).rejects.toThrow(/abort/i);
    }
  } finally { await fs.destroy(); }
});

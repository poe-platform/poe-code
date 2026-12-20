import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./index.js";
import { evalSyncFfprobe } from "./media.js";

// Recorded FFprobe 7.0.2 input: tagged mono PCM WAV with 100 silent samples.
const bytes = Buffer.from("524946462401000057415645666d74201000000001000100401f0000803e0000020010004c49535430000000494e464f494e414d05000000536f6e670000494152540500000042616e6400005874726107000000437573746f6d000064617461c8000000" + "00".repeat(200), "hex");
for (const explicit of [false, true]) for (const entries of [undefined, "stream=", "format=", "format_tags=", "chapter="]) {
  it(`keeps both INI header newlines with ${entries ?? "no sections"}, explicit=${explicit}`, async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.wav", bytes);
    const args = ["-v", "error", ...(entries === undefined ? [] : ["-show_entries", entries]),
      "-of", "ini", ...(explicit ? ["-f", "wav"] : []), "/in.wav"];
    const output: Uint8Array[] = [];
    let stderr = "";
    const result = await createFfprobeCommand({ limits: {
      maxMemoryBytes: 8388608, maxInputBytes: 300, maxOutputBytes: 8192, maxCpuMs: 1000
    } }).execute({ command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { output.push(chunk.slice()); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, stderr).toBe(0);
    expect(stderr).toBe("");
    expect(Buffer.concat(output)).toEqual(Buffer.from("# ffprobe output\n\n"));
    expect(evalSyncFfprobe(undefined, args, () => bytes)).toBe("# ffprobe output\n\n");
  });
}

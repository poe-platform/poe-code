import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// FFprobe 7.0.2 WASM recordings for a tagged WAV with 200 bytes of silent PCM.
const bytes = Buffer.from("524946462401000057415645666d74201000000001000100401f0000803e0000020010004c49535430000000494e464f494e414d05000000536f6e670000494152540500000042616e6400005874726107000000437573746f6d000064617461c8000000" + "00".repeat(200), "hex");
const cases = [
  ["stream_disposition=forced,default", "default=0\nforced=0\n"],
  ["stream_disposition=default", "default=0\n"],
  ["stream_disposition=absent", ""],
  ["format_tags=absent:stream_disposition=absent", "\n[format]\n[format.tags]\n"]
] satisfies [string, string][];

for (const [entries, fields] of cases) for (const explicit of [false, true]) {
  it(`omits unselected INI section spacing for ${entries}, forced WAV=${explicit}`, async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.wav", bytes);
    const args = ["-v", "error", "-show_entries", entries, "-of", "ini", ...(explicit ? ["-f", "wav"] : []), "/in.wav"];
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand({ limits: {
      maxMemoryBytes: 8388608, maxInputBytes: 300, maxOutputBytes: 8192, maxCpuMs: 1000
    } }).execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    const expected = `# ffprobe output\n\n[streams.stream.0]\n[streams.stream.0.disposition]\n${fields}`;
    expect({ ...result, stderr }).toEqual({ exitCode: 0, stderr: "" });
    expect(stdout).toBe(expected);
    expect(evalSyncFfprobe(undefined, args, () => bytes)).toBe(expected);
  });
}

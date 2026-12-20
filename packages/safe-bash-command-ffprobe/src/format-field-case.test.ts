import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded FFprobe 7.0.2 format rows; stdin filename was recorded with FFprobe 5.1.4.
const bytes = Buffer.concat([
  Buffer.from("524946462401000057415645666d74201000000001000100401f0000803e0000020010004c49535430000000494e464f494e414d05000000536f6e670000494152540500000042616e6400005874726107000000437573746f6d000064617461c8000000", "hex"),
  Buffer.alloc(200)
]);
const fields = ["format_name", "nb_streams", "size", "filename", "duration"];

for (const route of ["auto", "explicit", "pipe", "explicit-pipe"]) {
  const stdin = route.includes("pipe");
  const filename = stdin ? "pipe:0" : "/in.wav";
  const expected: Record<string, string | number> = {
    format_name: "wav", nb_streams: 1, filename,
    ...stdin ? {} : { size: "300", duration: "0.012500" }
  };
  it.each(fields)(`matches mixed-case format field %s (${route})`, async field => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    if (!stdin) await writeFuseFile(fs, filename, bytes);
    for (const selection of [field, field.toUpperCase(), field[0]!.toUpperCase() + field.slice(1)]) {
      const args = ["-v", "error", ...route.startsWith("explicit") ? ["-f", "wav"] : [],
        "-show_entries", `format=${selection}`, "-of", "json", filename];
      let output = "", error = "";
      const result = await createFfprobeCommand({ limits: {
        maxMemoryBytes: 8 * 1024 * 1024, maxInputBytes: bytes.length, maxOutputBytes: 8192, maxCpuMs: 1000
      } }).execute({
        command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() { if (stdin) yield bytes; } },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { error += new TextDecoder().decode(chunk); } }
      });
      expect(error).toBe("");
      expect(result.exitCode).toBe(0);
      const row = { format: field in expected ? { [field]: expected[field] } : {} };
      expect.soft(JSON.parse(output), selection).toEqual(row);
      if (route === "auto") expect.soft(JSON.parse(evalSyncFfprobe(bytes, args, () => bytes)!), selection).toEqual(row);
    }
  });
}

it("keeps section names case sensitive", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  let error = "";
  const result = await createFfprobeCommand().execute({
    command: "ffprobe", ...createCommandArguments(["-show_entries", "FORMAT=filename", "-of", "json", "/in.wav"]),
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write() { throw new Error("Unexpected output"); } },
    stderr: { async write(chunk) { error += new TextDecoder().decode(chunk); } }
  });
  expect(result.exitCode).toBe(1);
  expect(error).toContain("No match for section 'FORMAT'");
});

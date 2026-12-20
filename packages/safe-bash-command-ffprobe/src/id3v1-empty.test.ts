import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import fixture from "./fixtures/id3v1-empty.json" with { type: "json" };

it.each(fixture.cases)("matches recorded ID3v1 $name on files and pipes", async entry => {
  const bytes = Buffer.from(fixture.audioHex + entry.trailerHex, "hex");
  for (const mode of ["auto", "explicit", "pipe"]) {
    const pipe = mode === "pipe";
    const args = [...entry.args.slice(0, -1), ...(mode === "explicit" ? ["-f", "mp3"] : []), pipe ? "pipe:0" : "/in.mp3"];
    const fs = createMemoryFuseFileSystem();
    if (!pipe) await writeFuseFile(fs, "/in.mp3", bytes);
    let output = "", error = "";
    const result = await createFfprobeCommand({ limits: { maxInputBytes: bytes.length, maxOutputBytes: 8192, maxMemoryBytes: 8 * 1024 * 1024 } }).execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { if (pipe) yield bytes; } },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { error += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, error).toBe(0);
    expect(JSON.parse(output)).toEqual(pipe ? { format: {} } : entry.expected);
    expect(JSON.parse(evalSyncFfprobe(pipe ? bytes : undefined, args, () => bytes)!)).toEqual(pipe ? { format: {} } : entry.expected);
  }
});

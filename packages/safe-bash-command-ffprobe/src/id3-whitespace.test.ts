import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import fixture from "./fixtures/id3-whitespace.json" with { type: "json" };

for (const entry of fixture.cases) {
  it(`preserves recorded ID3v2 ${entry.name} on files and pipes`, async () => {
    const bytes = Buffer.from(entry.id3Hex + fixture.audioHex, "hex");
    for (const mode of ["auto", "explicit", "pipe"]) {
      const pipe = mode === "pipe";
      const args = ["-v", "error", "-show_entries", "format_tags=title,artist", "-of", "json",
        ...(mode === "explicit" ? ["-f", "mp3"] : []), pipe ? "pipe:0" : "/in.mp3"];
      const fs = createMemoryFuseFileSystem();
      if (!pipe) await writeFuseFile(fs, "/in.mp3", bytes);
      let output = "", error = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() { if (pipe) yield bytes; } },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { error += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, error).toBe(0);
      expect(JSON.parse(output)).toEqual({ format: { tags: entry.tags } });
      expect(JSON.parse(evalSyncFfprobe(pipe ? bytes : undefined, args, () => bytes)!))
        .toEqual({ format: { tags: entry.tags } });
    }
  });
}

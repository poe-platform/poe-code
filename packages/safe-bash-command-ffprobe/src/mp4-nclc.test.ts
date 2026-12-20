import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import fixture from "../../mp4-ast/src/fixtures/mp4-nclc.json" with { type: "json" };

for (const mode of ["file", "stdin", "sync"]) {
  it(`reports QuickTime nclc color without inventing a range via ${mode}`, async () => {
    const bytes = Buffer.from(fixture.inputBase64, "base64");
    const args = ["-v", "error", "-show_entries", "stream=pix_fmt,color_range,color_space,color_transfer,color_primaries", "-of", "json", mode === "file" ? "/in.mp4" : "-"];
    let output = "";
    if (mode === "sync") output = evalSyncFfprobe(bytes, args)!;
    else {
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/in.mp4", bytes);
        const result = await createFfprobeCommand().execute({
          command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
          signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() { yield bytes; } },
          stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { throw new Error(new TextDecoder().decode(chunk)); } }
        });
        expect(result.exitCode).toBe(0);
      } finally { await fs.destroy(); }
    }
    expect(JSON.parse(output).streams).toEqual([fixture.cases[0]!.expected]);
  });
}

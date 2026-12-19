import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

const bytes = readFileSync(new URL("./fixtures/safe-bash-command-audio/vbr.mp3", import.meta.url));
for (const route of ["file", "stdin", "sync"]) for (const explicit of [false, true]) for (const records of [false, true]) {
  it(`preserves Xing encoder-delay start fields for ${route}, explicit=${explicit}, records=${records}`, async () => {
    const args = ["-v", "error", ...(explicit ? ["-f", "mp3"] : []),
      ...(records ? ["-show_packets", "-show_frames"] : []), "-show_streams", "-show_format", "-of", "json", route === "stdin" ? "pipe:0" : "/input.mp3"];
    let output = "";
    if (route === "sync") output = evalSyncFfprobe(undefined, args, () => bytes)!;
    else {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.mp3", bytes);
      try {
        const result = await createFfprobeCommand().execute({
          command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
          signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {
            for (let offset = 0; offset < bytes.length; offset += 97) yield bytes.subarray(offset, offset + 97);
          } },
          stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { throw new Error(new TextDecoder().decode(chunk)); } }
        });
        expect(result.exitCode).toBe(0);
      } finally { await fs.destroy(); }
    }
    const result = JSON.parse(output);
    // Xing delay 576 + decoder delay 529 = 1105 samples at 48 kHz.
    expect(result.streams[0]).toMatchObject({ start_pts: 324870, start_time: "0.023021" });
    expect(result.format.start_time).toBe("0.023021");
    // Keep each existing duration path intact; this regression concerns only starts.
    const duration = route === "stdin" ? undefined : explicit || records ? "0.144000" : "0.120000";
    expect(result.streams[0].duration).toBe(duration);
    expect(result.format.duration).toBe(duration);
  });
}

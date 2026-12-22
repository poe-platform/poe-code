import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "./index.js";
import { evalSyncFfprobe } from "./media.js";

for (const sync of [true, false]) {
  it(`lists decimate once with dynamic inputs (${sync ? "sync" : "command"})`, async () => {
    const args = ["-hide_banner", "-filters"];
    let stdout = "", stderr = "";
    if (sync) stdout = evalSyncFfprobe(undefined, args)!;
    else {
      const fs = createMemoryFuseFileSystem();
      try {
        const result = await createFfprobeCommand().execute({
          command: "ffprobe", args, fs, cwd: "/", env: {},
          signal: new AbortController().signal,
          stdin: (async function* () {})(),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        expect(result.exitCode, stderr).toBe(0);
        expect(stderr).toBe("");
      } finally { await fs.destroy(); }
    }
    expect(stdout.split("\n").filter(line => line.trimStart().startsWith("decimate ")))
      .toEqual(["  decimate           N->V"]);
  });
}

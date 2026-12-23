import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded FFprobe 7.0.2 output; the final cue has no following timestamp.
it("reports signed LRC packet durations with automatic and forced input formats", async () => {
  const bytes = new TextEncoder().encode("[00:01.25]Hello world\n[00:03.00]Second line\n");
  const expected = { packets: [
    { pts: 1250, pts_time: "1.250000", duration: 1750, duration_time: "1.750000" },
    { pts: 3000, pts_time: "3.000000", duration: -1, duration_time: "-0.001000" }
  ] };
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.lrc", bytes);
    for (const explicit of [false, true]) {
      const args = ["-v", "error", ...(explicit ? ["-f", "lrc"] : []),
        "-show_entries", "packet=pts,pts_time,duration,duration_time", "-of", "json", "/in.lrc"];
      let output = "", diagnostic = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, diagnostic).toBe(0);
      expect(diagnostic).toBe("");
      expect(JSON.parse(output)).toEqual(expected);
      expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
    }
  } finally { await fs.destroy(); }
});

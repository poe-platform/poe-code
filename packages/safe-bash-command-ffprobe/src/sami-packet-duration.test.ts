import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded FFprobe 7.0.2 output; the final SYNC has no following timestamp.
it("reports signed SAMI packet durations with automatic and forced input formats", async () => {
  const bytes = new TextEncoder().encode(
    "<SAMI><BODY><SYNC Start=1000><P>Hello world<SYNC Start=3000><P>Second line</BODY></SAMI>"
  );
  const expected = { packets: [
    { pts: 1000, pts_time: "1.000000", duration: 2000, duration_time: "2.000000" },
    { pts: 3000, pts_time: "3.000000", duration: -1, duration_time: "-0.001000" }
  ] };
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.smi", bytes);
    for (const forced of [false, true]) {
      const args = ["-v", "error", ...(forced ? ["-f", "sami"] : []),
        "-show_entries", "packet=pts,pts_time,duration,duration_time", "-of", "json", "/in.smi"];
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, stderr).toBe(0);
      expect(stderr).toBe("");
      expect(JSON.parse(stdout)).toEqual(expected);
      expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
    }
  } finally { await fs.destroy(); }
});

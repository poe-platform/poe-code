import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import fixtures from "../../mp4-ast/src/fixtures/gif-frame-positions.json" with { type: "json" };

it("exposes original GIF frame packet positions through ffprobe field selection", async () => {
  const fixture = fixtures[0]!;
  const bytes = Buffer.from(fixture.hex, "hex");
  const args = ["-v", "error", "-f", "gif", "-show_entries",
    "frame=pts,duration,pkt_size,pkt_pos,key_frame", "-of", "json", "/clip.gif"];
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/clip.gif", bytes);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, stderr).toBe(0);
    expect(JSON.parse(stdout)).toEqual({ frames: fixture.frames });
    expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual({ frames: fixture.frames });
  } finally { await fs.destroy(); }
});

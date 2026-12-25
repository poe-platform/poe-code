import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

it("reports recorded native AQTitle packet positions through public ffprobe", async () => {
  // FFprobe 6.1.1 and upstream WASM 8.0.1 agree on these source byte positions.
  const bytes = new TextEncoder().encode("-->> 25\nAlpha café\n\n-->> 100\nBeta\n\n-->> 150\n");
  const args = ["-v", "error", "-f", "aqtitle", "-show_streams", "-show_packets", "-of", "json", "/input.txt"];
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.txt", bytes);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, stderr).toBe(0);
    expect(stderr).toBe("");
    expect(JSON.parse(stdout).packets.map((packet: { pos: string }) => packet.pos)).toEqual(["8", "30"]);
    expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(JSON.parse(stdout));
  } finally { await fs.destroy(); }
});

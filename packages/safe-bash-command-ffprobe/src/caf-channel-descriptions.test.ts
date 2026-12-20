import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import fixtures from "./fixtures/caf-channel-descriptions.json" with { type: "json" };

// Recorded independent FFprobe output for CAF channel-description lists.
for (const { inputHex, expected } of fixtures) for (const count of [false, true]) {
  it(`reports ordered CAF descriptions as ${expected.streams[0]!.channel_layout} (count=${count})`, async () => {
    const bytes = Buffer.from(inputHex, "hex");
    const args = ["-v", "error", "-f", "caf", ...(count ? ["-count_frames"] : []),
      "-show_entries", "stream=channels,channel_layout", "-of", "json", "/in.caf"];
    expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/in.caf", bytes);
    let output = "", diagnostic = "";
    const result = await createFfprobeCommand({ limits: {
      maxInputBytes: bytes.length, maxOutputBytes: 8192, maxMemoryBytes: 8388608, maxCpuMs: 1000
    } }).execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } }
    });
    expect(result.exitCode, diagnostic).toBe(0);
    expect(diagnostic).toBe("");
    expect(JSON.parse(output)).toEqual(expected);
  });
}

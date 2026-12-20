import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

const input = Buffer.from("89504e470d0a1a0a0000000d4948445200000002000000020802000000fdd49a730000000373424954050507f628bf6f0000000b49444154789c6360400600000e0001a99173b10000000049454e44ae426082", "hex");
for (const count of [false, true]) {
  it(`reports PNG significant precision${count ? " with -count_frames" : ""}`, async ({ onTestFinished }) => {
    const args = ["-v", "error", ...(count ? ["-count_frames"] : []), "-show_entries", "stream=width,bits_per_raw_sample", "-of", "json", "/in.png"];
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.png", input);
    let output = "", diagnostic = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, diagnostic).toBe(0);
    expect(JSON.parse(output).streams).toEqual([{ width: 2, bits_per_raw_sample: "7" }]);
    expect(JSON.parse(evalSyncFfprobe(undefined, args, () => input)!).streams).toEqual([{ width: 2, bits_per_raw_sample: "7" }]);
  });
}

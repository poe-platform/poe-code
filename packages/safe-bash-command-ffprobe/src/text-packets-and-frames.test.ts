import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import fixture from "./fixtures/text-packets-and-frames.json" with { type: "json" };

const bytes = Buffer.from(fixture.inputHex, "hex");

for (const format of [[], ["-f", "wav"]]) {
  it.each(fixture.cases)(`interleaves packet/frame text with ${format.length ? "explicit WAV" : "auto detection"}: $writer`, async ({ writer, stdout: expected }) => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.wav", bytes);
    const args = ["-v", "error", ...format, "-show_entries",
      "packet=pts,duration,size:frame=pts,nb_samples", "-of", writer, "/in.wav"];
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, stderr).toBe(0);
    expect(stderr).toBe("");
    expect(stdout).toBe(expected);
  });
}

it.each(fixture.cases)("shares packet/frame order with synchronous $writer output", ({ writer, stdout }) => {
  expect(evalSyncFfprobe(undefined, ["-show_entries", "packet=pts,duration,size:frame=pts,nb_samples",
    "-of", writer, "/in.wav"], () => bytes)).toBe(stdout);
});

it.each([
  ["packet", "packet,0\npacket,512\npacket,1024\npacket,1536\npacket,2048\n"],
  ["frame", "frame,0\nframe,512\nframe,1024\nframe,1536\nframe,2048\n"]
])("preserves %s-only output", (section, stdout) => {
  expect(evalSyncFfprobe(undefined, ["-show_entries", `${section}=pts`, "-of", "csv", "/in.wav"], () => bytes)).toBe(stdout);
});

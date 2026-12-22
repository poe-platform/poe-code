import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

async function run(args: string[], maxOutputBytes?: number) {
  const fs = createMemoryFuseFileSystem();
  const input = vi.fn(() => { throw new Error("Discovery must not read input"); });
  vi.spyOn(fs, "open").mockImplementation(input);
  let stdout = "", stderr = "";
  try {
    const result = await createFfprobeCommand({ limits: maxOutputBytes === undefined ? {} : { maxOutputBytes } }).execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { yield input(); } },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    expect(input).not.toHaveBeenCalled();
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

// Recorded FFmpeg 7.0.2 names, followed by the supported newer multilayer flag.
const expected = [
  "default", "dub", "original", "comment", "lyrics", "karaoke", "forced",
  "hearing_impaired", "visual_impaired", "clean_effects", "attached_pic", "timed_thumbnails",
  "non_diegetic", "captions", "descriptions", "metadata", "dependent", "still_image", "multilayer", ""
].join("\n");

for (const prefix of [[], ["-hide_banner"]]) {
  it(`lists dispositions without media (${prefix.join(" ")})`, async () => {
    const args = [...prefix, "-dispositions"];
    expect(await run(args)).toEqual({ exitCode: 0, stdout: expected, stderr: "" });
    const read = vi.fn(() => { throw new Error("Discovery must not open a file"); });
    expect(evalSyncFfprobe(undefined, args, read)).toBe(expected);
    expect(read).not.toHaveBeenCalled();
  });
}

it("checks the disposition output limit before publishing", async () => {
  const bytes = new TextEncoder().encode(expected).length;
  expect(await run(["-dispositions"], bytes)).toEqual({ exitCode: 0, stdout: expected, stderr: "" });
  const limited = await run(["-dispositions"], bytes - 1);
  expect(limited.exitCode).toBe(1);
  expect(limited.stdout).toBe("");
  expect(limited.stderr).toContain("Resource limit exceeded for maxOutputBytes");
});

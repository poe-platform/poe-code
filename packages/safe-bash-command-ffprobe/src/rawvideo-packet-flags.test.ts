import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";
import cases from "./fixtures/rawvideo-packet-flags.json" with { type: "json" };

// Recorded FFmpeg 7 packet flags for complete frames and five-byte short tails.
it.each(cases)("reports rawvideo packet flags for $case.name", async ({ case: input, expected }) => {
  const bytes = Buffer.from(input.inputHex, "hex");
  const fs = createMemoryFuseFileSystem();
  try {
    if (!input.stdin) await writeFuseFile(fs, "/in.raw", bytes);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(input.args),
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: (async function* () {
        if (input.stdin) for (let offset = 0; offset < bytes.length; offset += 7) yield bytes.subarray(offset, offset + 7);
      })(),
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, stderr).toBe(0);
    expect(stderr).toBe("");
    expect(JSON.parse(stdout)).toEqual(expected);
  } finally {
    await fs.destroy();
  }
});

import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, setattrFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";
import recorded from "./fixtures/image-sequence-seek.json" with { type: "json" };

// Recorded FFprobe 7.0.2 image2 results, including packet path metadata and counts.
it.each(recorded.cases)("matches image sequence seek $name", async ({ args, fileCount, expected }) => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  for (const [name, [hex, mtime]] of Object.entries(recorded.files).slice(0, fileCount)) {
    await writeFuseFile(fs, `/${name}`, Buffer.from(hex!, "hex"));
    await setattrFusePath(fs, `/${name}`, { mtimeNs: BigInt(mtime!) });
  }
  let stdout = "", stderr = "";
  const result = await createFfprobeCommand().execute({
    command: "ffprobe", ...createCommandArguments(args),
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
  });
  expect(result.exitCode, stderr).toBe(0);
  expect(stderr).toBe("");
  expect(JSON.parse(stdout)).toEqual(expected);
});

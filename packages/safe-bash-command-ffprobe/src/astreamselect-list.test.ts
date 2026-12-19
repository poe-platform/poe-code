import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

it("lists astreamselect with dynamic inputs and outputs in both entry points", async () => {
  const sync = evalSyncFfprobe(undefined, ["-filters"])!;
  expect(sync.split("\n").find(line => line.includes("astreamselect"))).toContain("N->N");
  const fs = createMemoryFuseFileSystem();
  let stdout = "";
  try {
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(["-filters"]), cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write() {} }
    });
    expect(result.exitCode).toBe(0);
    expect(stdout).toBe(sync);
  } finally { await fs.destroy(); }
});

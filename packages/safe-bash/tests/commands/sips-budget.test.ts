import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createSipsCommand } from "../../src/commands/sips/index.js";

it("the pinned sips command honors the owner budget before replacing an image", async () => {
  const fs = createMemoryFuseFileSystem();
  const png = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAABAAAAAMCAIAAADkharWAAAAKklEQVR4nGO8LifJgA3o7xPBKs6EVRQPGA4aWNxFlmKV+MgQTR0bhoMGAD9wBHVBsGBTAAAAAElFTkSuQmCC", "base64"));
  const original = new TextEncoder().encode("original");
  const reason = new Error("owner budget exhausted");
  await writeFuseFile(fs, "/in.png", png);
  await writeFuseFile(fs, "/out.png", original);
  let checks = 0;
  let outputBytes = 0;
  try {
    await assert.rejects(async () => createSipsCommand().execute({
      command: "sips", args: createCommandArguments(["-z", "24", "32", "in.png", "--out", "out.png"]).args,
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { outputBytes += bytes.length; } },
      stderr: { async write(bytes) { outputBytes += bytes.length; } },
      checkBudget() { checks++; throw reason; },
    }), error => error === reason);
    assert.equal(checks, 1);
    assert.equal(outputBytes, 0);
    assert.deepEqual(await readFuseFile(fs, "/out.png"), original);
  } finally { await fs.destroy(); }
});

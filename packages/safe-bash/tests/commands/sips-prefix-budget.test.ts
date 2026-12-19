import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { sipsCommands } from "../../src/commands/sips/index.js";

it("queries properties through the pinned sips plugin at the exact input budget", async () => {
  const png = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAABAAAAAMCAIAAADkharWAAAAKklEQVR4nGO8LifJgA3o7xPBKs6EVRQPGA4aWNxFlmKV+MgQTR0bhoMGAD9wBHVBsGBTAAAAAElFTkSuQmCC", "base64"));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.png", png);
  const shell = new Shell({ fs }).use(sipsCommands({ limits: { maxInputBytes: 99 } }));
  try {
    for (const property of ["pixelWidth", "all"]) {
      const result = await shell.exec(`sips -g ${property} /in.png`);
      assert.partialDeepStrictEqual(result, { exitCode: 0, stderr: "" });
      assert.ok(result.stdout.includes("pixelWidth: 16"));
    }
    assert.equal((await shell.exec("sips -g all /in.png /in.png")).exitCode, 1);
  } finally { await shell.dispose(); }
});

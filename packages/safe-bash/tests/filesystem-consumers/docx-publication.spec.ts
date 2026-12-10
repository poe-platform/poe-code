import { expect, it } from "vitest";
import { Shell } from "../../src/shell/shell.js";
import { createMemoryFuseFileSystem, statFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { comparePublicationIdentity } from "safe-bash-docx-engine/publication";

it("preserves explicit input comparison through the shell filesystem scope", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new Uint8Array([1]));
  await writeFuseFile(fs, "/output", new Uint8Array([2]));
  let comparison: Promise<unknown> | undefined;
  const shell = new Shell({ fs:fs }).use({ name: "publication-comparison", setup(host) {
    host.commands.register({ name: "compare", async execute(context) {
      comparison = Promise.all([statFusePath(context.fs,"/output"),statFusePath(context.fs,"/input")]).then(([left,right])=>comparePublicationIdentity(left,right));
      await comparison.catch(() => {});
      return { exitCode: 0 };
    } });
  } });
  try {
    await shell.exec("compare");
    await expect(comparison).resolves.toBe("distinct");
  } finally { await shell.dispose(); }
});

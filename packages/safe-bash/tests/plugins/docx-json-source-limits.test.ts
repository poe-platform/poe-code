import assert from "node:assert/strict";
import test from "node:test";
import { portableRuntime } from "../helpers/portable-runtime.js";

test("bundled docx stops JSON file reads at the declared byte limit", async context => {
  const { api } = await portableRuntime(`
    export { Shell } from "./src/shell/index.ts";
    export { createMemoryFuseFileSystem } from "./src/fs/memory/index.ts";
    export { docxCommands } from "./src/commands/docx/index.ts";
    export { writeFuseFile, statFusePath } from "@poe-code/safe-fs/runtime-core";
  `);
  const fs = api.createMemoryFuseFileSystem();
  const shell = new api.Shell({ fs }).use(api.docxCommands());
  context.after(async () => { await shell.dispose(); await fs.destroy(); });
  await api.writeFuseFile(fs, "/content.json", new TextEncoder().encode(" ".repeat(160)));
  let reads = 0;
  let releases = 0;
  const read = fs.read.bind(fs);
  const release = fs.release.bind(fs);
  fs.read = async (ino, fh, offset, size, options) => {
    reads++;
    return read(ino, fh, offset, Math.min(size, 32), options);
  };
  fs.release = async (ino, fh) => {
    await release(ino, fh);
    releases++;
  };
  const result = await shell.exec("docx create --content-file /content.json --limit xmlPartBytes=64 -o /output.docx --json");
  assert.equal(result.exitCode, 4, result.stdout + result.stderr);
  assert.equal(reads, 3);
  assert.equal(releases, 1);
  assert.equal(JSON.parse(result.stdout).errors[0].code, "limit-exceeded");
  await assert.rejects(api.statFusePath(fs, "/output.docx"), { code: "ENOENT" });
});

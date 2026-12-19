import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool displays ICC header labels and preserves raw selectors", async t => {
  const profile = Buffer.alloc(132);
  profile.writeUInt32BE(132);
  profile.write("APPL", 4);
  profile.write("mntr", 12);
  profile.write("acsp", 36);
  profile.write("MSFT", 40);
  profile.write("APPL", 48);
  profile.write("APPL", 80);
  const payload = Buffer.concat([Buffer.from("ICC_PROFILE\0"), Buffer.from([1, 1]), profile]);
  const bytes = new Uint8Array(Buffer.concat([Buffer.from([255, 216, 255, 226, 0, payload.length + 2]), payload, Buffer.from([255, 217])]));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/image.jpg", bytes);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const raw = { ProfileClass: "mntr", PrimaryPlatform: "MSFT", ProfileCMMType: "APPL", DeviceManufacturer: "APPL", ProfileCreator: "APPL" };
  const displayed = { ProfileClass: "Display Device Profile", PrimaryPlatform: "Microsoft Corporation", ProfileCMMType: "Apple Computer Inc.",
    DeviceManufacturer: "Apple Computer Inc.", ProfileCreator: "Apple Computer Inc." };
  for (const mode of ["display", "numeric", "tag#"]) {
    const tags = Object.keys(raw).map(name => "-" + name + (mode === "tag#" ? "#" : "")).join(" ");
    const result = await shell.exec(`exiftool -j ${mode === "numeric" ? "-n " : ""}${tags} /image.jpg`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "/image.jpg", ...(mode === "display" ? displayed : raw) }]);
  }
  assert.deepEqual(await readFuseFile(fs, "/image.jpg"), bytes);
});

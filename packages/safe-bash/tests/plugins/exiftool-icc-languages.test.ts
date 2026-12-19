import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool retains ICC languages directly and in command substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  // One-pixel PNG with an ICC mluc description: fr-FR followed by en-US.
  const png = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAAfWlDQ1BTYW1wbGUAAHictcq7CcJgAIXRo1g6g6S0dAbB2EpEULuQhwaSGP7oHm7pAg6gSIos4FcdLhdvmK1o2ntItuvoeDpHRqVZ3/lfk7zoMzyRN/UjG/Yp5mWIEyywLNrDfnBsJ7gpVWqRUpBqvaQqvc3XF/XPV5Fu9C4+Hioa0W1M9KwAAAAMSURBVHicY3Cr2AIAAnoBc3A/LQkAAAAASUVORK5CYII=", "base64"));
  await writeFuseFile(fs, "/image.png", png);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const json = await shell.exec("exiftool -j -ProfileDescription -ProfileDescription-fr-FR image.png");
  assert.equal(json.exitCode, 0, json.stderr);
  assert.equal(json.stderr, "");
  assert.deepEqual(JSON.parse(json.stdout), [{ SourceFile: "image.png", ProfileDescription: "English profile", "ProfileDescription-fr-FR": "Profil français" }]);
  const substitution = await shell.exec('value=$(exiftool -s3 -ProfileDescription-fr-FR image.png); exiftool -p "$value" image.png');
  assert.deepEqual({ exitCode: substitution.exitCode, stdout: substitution.stdout, stderr: substitution.stderr },
    { exitCode: 0, stdout: "Profil français\n", stderr: "" });
  assert.deepEqual(await readFuseFile(fs, "/image.png"), png);
});

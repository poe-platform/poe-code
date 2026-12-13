import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";


import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { Shell, createMemoryFuseFileSystem, FsError, standardCommands } from "../../../../src/index.js";

// Recorded GNU Bash 5.3.0(1), Darwin arm64, C locale.
const reference = JSON.parse(readFileSync(new URL("../native-reference.json", import.meta.url), "utf8")) as {
  id: string; script: string; observed: { stdout: string; stderr: string };
}[];

for (const item of reference) test(`preserved native mapping ${item.id}`, async () => {
  const fs = createMemoryFuseFileSystem();
  for (const directory of ["work/target", "work/onlylocal", "work/home", "work/rel/target", "p1/target", "p2/target", "p1/denied", "p2/denied", "p2/problem"]) {
    await mkdirFusePath(fs, `/fixture/${directory}`, { recursive: true });
  }
  await writeFuseFile(fs, "/fixture/p1/problem", new TextEncoder().encode("candidate file"));
  await writeFuseFile(fs, "/fixture/work/localfile", new TextEncoder().encode("fallback file"));
  await symlinkFusePath(fs, "p1", "/fixture/alias");
  const native = fs;
  const access = native.access;
  native.access = async (ino, mode, options) => {
    const path = new TextDecoder().decode((await native.getpath!(ino)).bytes());
    if (path === "/fixture/p1/denied") throw new FsError("EACCES", { path });
    return access(ino, mode, options);
  };
  const shell = new Shell({ fs: native, cwd: "/fixture/work", env: { ROOT: "/fixture", HOME: "/fixture/work/home", OLDPWD: "/fixture", PATH: "" } }).use(standardCommands());
  try {
    const result = await shell.exec(item.script + '\nstatus=$?; printf "status=%s\\nPWD=%s\\nOLDPWD=%s\\n" "$status" "$PWD" "$OLDPWD"');
    assert.equal(result.exitCode, 0, "the final snapshot command, not the cd status");
    assert.equal(result.stdout, item.observed.stdout);
    const diagnostic = (value: string) => value.replace(/^(?:cd-prerequisite-probe|shell): line 1: /, "");
    assert.equal(diagnostic(result.stderr), diagnostic(item.observed.stderr));
  } finally { await shell.dispose(); }
});

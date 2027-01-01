import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, setattrFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { touchCommands } from "../../src/commands/touch/index.js";
import { mvCommands } from "../../src/commands/mv/index.js";
import { rmCommands } from "../../src/commands/rm/index.js";
import { filesystemCommands } from "../../src/commands/filesystem.js";

const contents = Uint8Array.from(Buffer.from("70726573657276656400ff", "hex"));
const replacement = new TextEncoder().encode("replacement");

for (const [selection, atimeNs, mtimeNs] of [
  ["", 0n, 0n], ["-a", 0n, 22n], ["-m", 11n, 0n], ["-am", 0n, 0n],
] as const) for (const [state, change, targetPath, replacementPath] of [
  ["unchanged", ":", "/target", "/replacement"],
  ["renamed", "mv /target /moved", "/moved", "/replacement"],
  ["replaced", "mv /target /moved; mv /replacement /target", "/moved", "/target"],
  ["unlinked", "rm /target", undefined, "/replacement"],
  ["retargeted symlink", "rm /link; ln -s /replacement /link", "/target", "/replacement"],
] as const) test(`touch ${selection || "both"} updates retained stdout: ${state}`, async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(touchCommands()).use(mvCommands()).use(rmCommands());
  shell.commands.register(filesystemCommands().find(command => command.name === "ln")!);
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/target", contents);
  await writeFuseFile(fs, "/replacement", replacement);
  await setattrFusePath(fs, "/target", { atimeNs: 11n, mtimeNs: 22n });
  await setattrFusePath(fs, "/replacement", { atimeNs: 33n, mtimeNs: 44n });
  await symlinkFusePath(fs, "/target", "/link");
  const open = fs.open, release = fs.release;
  let opens = 0, releases = 0;
  fs.open = async (...args) => { opens++; return open(...args); };
  fs.release = async (ino, fh, options) => {
    releases++;
    const stat = await fs.getattr(ino, fh);
    assert.deepEqual([stat.atimeNs, stat.mtimeNs], [atimeNs, mtimeNs]);
    const reader = await open(ino, { access: "read" });
    try { assert.deepEqual(await fs.read(ino, reader, 0n, contents.length), contents); }
    finally { await release(ino, reader); }
    return release(ino, fh, options);
  };
  const result = await shell.exec(`exec 3>>${state === "retargeted symlink" ? "/link" : "/target"}; ${change}; touch ${selection} -d @0 - >&3`);
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
  assert.deepEqual([opens, releases], [1, 1]);
  fs.open = open;
  fs.release = release;
  const other = await statFusePath(fs, replacementPath);
  assert.deepEqual([other.atimeNs, other.mtimeNs], [33n, 44n]);
  assert.deepEqual(await readFuseFile(fs, replacementPath), replacement);
  if (targetPath) assert.deepEqual(await readFuseFile(fs, targetPath), contents);
  else await assert.rejects(statFusePath(fs, "/target"), { code: "ENOENT" });
  await assert.rejects(statFusePath(fs, "/-"), { code: "ENOENT" });
});

for (const redirect of [">>", "<>"]) test(`touch preserves stdout cursor and ${redirect} write mode`, async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(touchCommands()).use(mvCommands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/target", contents);
  shell.commands.register({ name: "position", async execute(context) {
    await context.stdoutFile!.seek!(2n);
    return { exitCode: 0 };
  } });
  shell.commands.register({ name: "check-write", async execute(context) {
    assert.equal(context.stdoutFile!.position, 2n);
    assert.deepEqual(await readFuseFile(fs, "/moved"), contents);
    await context.stdout.write(Uint8Array.of(65));
    return { exitCode: 0 };
  } });
  const result = await shell.exec(`exec 3${redirect}/target; position >&3; mv /target /moved; touch -d @0 - >&3 && check-write >&3`);
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
  const expected = redirect === ">>" ? Uint8Array.from([...contents, 65]) : contents.with(2, 65);
  assert.deepEqual(await readFuseFile(fs, "/moved"), expected);
});

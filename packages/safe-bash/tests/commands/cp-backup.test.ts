import { readFuseDirectory, readFuseFile, readlinkFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "./helpers.js";
import { Shell } from "../../src/shell/index.js";
import { agentCommands } from "../../src/plugins/index.js";

for (const [command, backup] of [
  ["cp --backup=numbered input output", "output.~1~"],
  ["cp -b --suffix=.saved input output", "output.saved"],
  ["cp -b -S .audit input output", "output.audit"],
  ["cp -bS.audit input output", "output.audit"],
  ["cp --backup=simple input output", "output~"],
  ["cp --backup input output", "output~"],
] as const) {
  test(command, async () => {
    const fs = await fixture({ input: "new\n", output: "old\n" });
    const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/work/${backup}`)), "old\n");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output")), "new\n");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/input")), "new\n");
  });
}

test("numbered and existing backups advance beyond the highest existing number", async () => {
  const fs = await fixture({ input: "new", output: "old", "output.~2~": "previous" });
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
  assert.equal((await shell.exec("cp --backup=existing input output")).exitCode, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output.~3~")), "old");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output.~2~")), "previous");
  assert.equal((await shell.exec("cp --backup=numbered input output")).exitCode, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output.~4~")), "new");
});

test("recursive copies back up replaced leaves and preserve destination symlinks", async () => {
  const fs = await fixture({ "source/file": "new", "target/source/file": "old", referent: "linked" });
  await symlinkFusePath(fs, "referent", "/work/link");
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
  assert.equal((await shell.exec("cp -Rb source target")).exitCode, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/target/source/file~")), "old");
  assert.equal((await shell.exec("cp -b source/file link")).exitCode, 0);
  assert.equal(await readlinkFusePath(fs, "/work/link~"), "referent");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/referent")), "linked");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/link")), "new");
});

test("backup validation and same-file errors leave files unchanged", async () => {
  const fs = await fixture({ input: "new", output: "old" });
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
  for (const command of ["cp --backup=invalid input output", "cp -bn input output", "cp -b input input", "cp -b -S input output"]) {
    assert.notEqual((await shell.exec(command)).exitCode, 0, command);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/input")), "new");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output")), "old");
    assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => Buffer.from(entry.name).toString()).sort(), ["input", "output"]);
  }
});

test("disabled backups and missing destinations do not create backup files", async () => {
  const fs = await fixture({ input: "new", output: "old" });
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
  assert.equal((await shell.exec("cp --backup=none input output; cp -b input missing")).exitCode, 0);
  assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => Buffer.from(entry.name).toString()).sort(), ["input", "missing", "output"]);
});

test("backup defaults use exported shell settings and simple backups replace previous backups", async () => {
  const fs = await fixture({ input: "new", output: "old", "output.saved": "previous" });
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
  assert.equal((await shell.exec("VERSION_CONTROL=simple SIMPLE_BACKUP_SUFFIX=.saved cp -b input output")).exitCode, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output.saved")), "old");
  assert.equal((await shell.exec("VERSION_CONTROL=numbered cp --backup input output")).exitCode, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output.~1~")), "new");
});

test("backup suffix cannot overwrite the source", async () => {
  const fs = await fixture({ output: "old", "output.saved": "new" });
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
  const result = await shell.exec("cp -b -S .saved output.saved output");
  assert.equal(result.exitCode, 1);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output.saved")), "new");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output")), "old");
});

test("backup publication refusal is admitted before modifying any destination", async () => {
  const fs = await fixture({ input: "new", output: "old" });
  const restricted = { ...fs };
  delete restricted.publish;
  const shell = new Shell({ fs: restricted, cwd: "/work" }).use(agentCommands());
  assert.equal((await shell.exec("cp -b input output")).exitCode, 1);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output")), "old");
  assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => Buffer.from(entry.name).toString()).sort(), ["input", "output"]);
});

test("cp, mv, and ln enable backups with -S alone, normalize empty/slash suffixes, and match control prefixes", async () => {
  const fs = await fixture({ src: "new\n", cp1: "old\n", cp2: "old\n", mv_src: "new\n", mv1: "old\n", ln1: "old\n" });
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
  assert.equal((await shell.exec("cp -S .bak src cp1")).exitCode, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/cp1.bak")), "old\n");
  assert.equal((await shell.exec("cp -b -S a/b src cp2")).exitCode, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/cp2~")), "old\n");
  assert.equal((await shell.exec("cp --backup=num src cp1")).exitCode, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/cp1.~1~")), "new\n");
  assert.equal((await shell.exec("mv -S .bak mv_src mv1")).exitCode, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/mv1.bak")), "old\n");
  assert.equal((await shell.exec("ln -s -S .bak src ln1")).exitCode, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/ln1.bak")), "old\n");
});

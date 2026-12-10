import { readFuseFile, statFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "./helpers.js";
import { Shell } from "../../src/shell/index.js";
import { agentCommands } from "../../src/plugins/index.js";

test("remove-destination replaces an inode while preserving other hard links", async () => {
  const fs = await fixture({ input: "old\n", second: "new\n" });
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
  const result = await shell.exec("ln input link; cp --remove-destination second input; cat link");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "old\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/input")), "new\n");
});

for (const dangling of [false, true]) {
  test(`remove-destination replaces a ${dangling ? "dangling" : "live"} destination symlink`, async () => {
    const fs = await fixture({ input: "new", ...(dangling ? {} : { referent: "old" }) });
    await symlinkFusePath(fs, "referent", "/work/output");
    const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
    const result = await shell.exec("cp --remove-destination input output");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal((await statFusePath(fs, "/work/output", {followFinal:false})).type, "file");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output")), "new");
    if (dangling) await assert.rejects(statFusePath(fs, "/work/referent"), { code: "ENOENT" });
    else assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/referent")), "old");
  });
}

test("remove-destination handles recursive leaves, backups, no-clobber and missing targets", async () => {
  const fs = await fixture({ "source/file": "new", "target/source/file": "old", input: "new", output: "old" });
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
  const result = await shell.exec("ln target/source/file link; cp -R --remove-destination source target; cp -n --remove-destination input output; cat output; cp -b --remove-destination input output; cp --remove-destination input missing; cat link");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "oldold");
  for (const path of ["target/source/file", "output", "missing"]) {
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/work/${path}`)), "new");
  }
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output~")), "old");
});

test("remove-destination rejects same-file and directory replacements without deleting data", async () => {
  const fs = await fixture({ input: "old", "directory/file": "retained" });
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
  for (const command of ["cp --remove-destination input input", "cp -T --remove-destination input directory"]) {
    assert.equal((await shell.exec(command)).exitCode, 1, command);
  }
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/input")), "old");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/directory/file")), "retained");
});

for (const capability of ["unlink", "create"] as const) {
  test(`remove-destination admits ${capability} before changing any destination`, async () => {
    const fs = await fixture({ input: "new", output: "old" });
    const restricted = { ...fs };
    delete restricted[capability];
    const shell = new Shell({ fs: restricted, cwd: "/work" }).use(agentCommands());
    assert.equal((await shell.exec("cp --remove-destination input output")).exitCode, 1);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output")), "old");
  });
}

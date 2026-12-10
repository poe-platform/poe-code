import { readFuseFile, setattrFusePath, statFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "./helpers.js";
import { Shell } from "../../src/shell/index.js";
import { agentCommands } from "../../src/plugins/index.js";

for (const option of ["-u", "--update", "--update=older"]) {
  for (const destinationTime of [undefined, 1000, 2000, 3000]) {
    test(`cp ${option} updates a destination with timestamp ${destinationTime}`, async () => {
      const fs = await fixture({ source: "new", ...(destinationTime === undefined ? {} : { output: "old" }) });
      await setattrFusePath(fs, "/work/source", {atimeNs:BigInt(2000)*1000000n,mtimeNs:BigInt(2000)*1000000n});
      if (destinationTime !== undefined) await setattrFusePath(fs, "/work/output", {atimeNs:BigInt(destinationTime)*1000000n,mtimeNs:BigInt(destinationTime)*1000000n});
      const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
      const result = await shell.exec(`cp ${option} -v source output`);
      const copied = destinationTime === undefined || destinationTime < 2000;
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, copied ? "'source' -> 'output'\n" : "");
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output")), copied ? "new" : "old");
      if (!copied) assert.equal((await statFusePath(fs, "/work/output")).mtimeNs, BigInt(Math.round((destinationTime) * 1_000_000)));
    });
  }
}

test("cp accepts explicit update policies and disables mode preservation in shell scripts", async () => {
  const shell = new Shell({ fs: (await fixture({})), cwd: "/work" }).use(agentCommands());
  try {
    const result = await shell.exec('echo x > a; echo y > b; touch -d 2001-01-01 b; cp --update=older a b; cat b; echo y > c; cp --update=none a c; echo "st=$?"; cat c; chmod 600 a; cp -p --no-preserve=mode a d; echo "st=$?"');
    assert.equal(result.stdout, "x\nst=0\ny\nst=0\n");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  } finally {
    await shell.dispose();
  }
});

test("cp update traverses newer directories and compares each leaf before backups or replacement", async () => {
  const fs = await fixture({ "source/older": "new", "source/newer": "new", "source/missing": "new", "target/older": "old", "target/newer": "old" });
  for (const path of ["source", "source/older", "source/newer", "source/missing"]) await setattrFusePath(fs, `/work/${path}`, {atimeNs:BigInt(2000)*1000000n,mtimeNs:BigInt(2000)*1000000n});
  await setattrFusePath(fs, "/work/target", {atimeNs:BigInt(3000)*1000000n,mtimeNs:BigInt(3000)*1000000n});
  await setattrFusePath(fs, "/work/target/older", {atimeNs:BigInt(1000)*1000000n,mtimeNs:BigInt(1000)*1000000n});
  await setattrFusePath(fs, "/work/target/newer", {atimeNs:BigInt(3000)*1000000n,mtimeNs:BigInt(3000)*1000000n});
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
  const result = await shell.exec("cp -RuTb --remove-destination source target");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "");
  for (const path of ["older", "missing", "newer"]) {
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/work/target/${path}`)), path === "newer" ? "old" : "new");
  }
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/target/older~")), "old");
  await assert.rejects(statFusePath(fs, "/work/target/newer~"), { code: "ENOENT" });
});

test("cp update follows destination symlink timestamps and respects no-clobber", async () => {
  const fs = await fixture({ source: "new", referent: "old", output: "old" });
  await setattrFusePath(fs, "/work/source", {atimeNs:BigInt(2000)*1000000n,mtimeNs:BigInt(2000)*1000000n});
  await setattrFusePath(fs, "/work/referent", {atimeNs:BigInt(3000)*1000000n,mtimeNs:BigInt(3000)*1000000n});
  await setattrFusePath(fs, "/work/output", {atimeNs:BigInt(1000)*1000000n,mtimeNs:BigInt(1000)*1000000n});
  await symlinkFusePath(fs, "referent", "/work/link");
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
  for (const command of ["cp -u source link", "cp -un source output"]) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "");
  }
  assert.equal((await statFusePath(fs, "/work/link", {followFinal:false})).type, "symlink");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/referent")), "old");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output")), "old");
});

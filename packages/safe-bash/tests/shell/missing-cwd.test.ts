import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, readFuseFile, renameFusePath } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";

for (const missing of [false, true]) {
  for (const body of ["x=$i", "(( x += 1 ))"]) {
    test(`pure computation keeps cwd lookups bounded (missing=${missing}): ${body}`, async context => {
      const base = "/d".repeat(20);
      const { fs, shell } = setup({ cwd: missing ? `${base}/pending` : base });
      context.after(() => shell.dispose());
      await mkdirFusePath(fs, base, { recursive: true });
      const counts = { lookup: 0, forget: 0 };
      const { lookup, forget } = fs;
      fs.lookup = async (...args) => { counts.lookup++; return lookup(...args); };
      fs.forget = async (...args) => { counts.forget++; return forget(...args); };
      const samples: typeof counts[] = [];
      for (const iterations of [1, 100]) {
        counts.lookup = counts.forget = 0;
        const result = await shell.exec(`x=0; for i in {1..${iterations}}; do ${body}; done; say "$? $x"`);
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, `0 ${iterations}\n`, ""]);
        samples.push({ ...counts });
      }
      assert.deepEqual(samples[1], samples[0], "pure loop iterations must not retry an unresolved cwd");
      assert.ok(samples[1]!.lookup <= 84, "cwd resolution must stay bounded by path depth");
    });
  }
}

for (const writeBeforeRename of [false, true]) test(`a created cwd is pinned before commands and relative redirects (writeBeforeRename=${writeBeforeRename})`, async context => {
  const { fs, shell } = setup({ cwd: "/pending" });
  context.after(() => shell.dispose());
  shell.commands.register({ name: "create-cwd", async execute() {
    await mkdirFusePath(fs, "/pending");
    return { exitCode: 0 };
  } });
  shell.commands.register({ name: "move-cwd", async execute() {
    await renameFusePath(fs, "/pending", "/moved");
    await mkdirFusePath(fs, "/pending");
    return { exitCode: 0 };
  } });
  const result = await shell.exec(`x=0; : >before; say "$?"; create-cwd; x=1; ${writeBeforeRename ? "say created >value;" : ""} move-cwd; ((x++)); say renamed >>value; say "$(<value)"; pwd -P`);
  const contents = `${writeBeforeRename ? "created\n" : ""}renamed\n`;
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, `1\n${contents}/moved\n`);
  assert.match(result.stderr, /before/);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/moved/value")), contents);
  await assert.rejects(readFuseFile(fs, "/pending/value"), { code: "ENOENT" });
});

test("cwd creation between executions is visible to relative redirects", async context => {
  const { fs, shell } = setup({ cwd: "/pending" });
  context.after(() => shell.dispose());
  const initial = await shell.exec("x=1");
  assert.deepEqual([initial.exitCode, initial.stdout, initial.stderr], [0, "", ""]);
  await mkdirFusePath(fs, "/pending");
  const result = await shell.exec('say created >value; say "$(<value)"');
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "created\n", ""]);
});

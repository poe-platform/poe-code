import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, readFuseFile, renameFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { agentCommands } from "../../src/plugins/index.js";
import { setup } from "./helpers.js";

for (const source of ["(( x += 1 ));", "[[ constant == constant ]]; (( x += 1 ));"]) {
  test(`pure session turns do not traverse cwd: ${source}`, async context => {
    const cwd = "/d".repeat(30);
    const { fs, shell } = setup({ cwd });
    shell.use(agentCommands());
    context.after(() => shell.dispose());
    await mkdirFusePath(fs, cwd, { recursive: true });
    const counts = { lookup: 0, getpath: 0, forget: 0 };
    const { lookup, getpath, forget } = fs;
    fs.lookup = async (...args) => { counts.lookup++; return lookup(...args); };
    fs.getpath = async (...args) => { counts.getpath++; return getpath!(...args); };
    fs.forget = async (...args) => { counts.forget += args[1]; return forget(...args); };
    for (const calls of [1, 100]) {
      const session = shell.createSession();
      try {
        assert.equal((await session.exec("x=0")).exitCode, 0);
        counts.lookup = counts.getpath = counts.forget = 0;
        for (let turn = 0; turn < calls; turn++) {
          const result = await session.exec(source.repeat(100 / calls));
          assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
        }
        assert.equal(session.state?.variables?.x, "100");
      } finally { await session.dispose(); }
      assert.deepEqual(counts, { lookup: 0, getpath: 0, forget: 0 });
    }
  });
}

test("a relative arithmetic read pins cwd before a later rename", async context => {
  const { fs, shell } = setup({ cwd: "/work" });
  context.after(() => shell.dispose());
  await mkdirFusePath(fs, "/work");
  await mkdirFusePath(fs, "/replacement");
  await writeFuseFile(fs, "/work/value", new TextEncoder().encode("7"));
  await writeFuseFile(fs, "/replacement/value", new TextEncoder().encode("99"));
  shell.commands.register({ name: "relocate", async execute() {
    await renameFusePath(fs, "/work", "/moved");
    await renameFusePath(fs, "/replacement", "/work");
    return { exitCode: 0 };
  } });
  const session = shell.createSession();
  context.after(() => session.dispose());
  const result = await session.exec('(( x = 1 )); (( x += $(<value) )); relocate; (( x += $(<value) )); say "$x" >result; pwd -P');
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "/moved\n", ""]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/moved/result")), "15\n");
  assert.equal((await session.exec('say "$(<result)"')).stdout, "15\n");
});

test("deferred session cwd follows external path changes and explicit state and filesystem overrides", async context => {
  const { fs, shell } = setup({ cwd: "/work" });
  context.after(() => shell.dispose());
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/value", new TextEncoder().encode("7"));
  const session = shell.createSession();
  context.after(() => session.dispose());
  assert.equal((await session.exec("(( x = 1 ))")).exitCode, 0);
  await renameFusePath(fs, "/work", "/moved");
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/value", new TextEncoder().encode("11"));
  const current = await session.exec('(( x += $(<value) )); say "$x"');
  assert.deepEqual([current.exitCode, current.stdout, current.stderr], [0, "12\n", ""]);
  session.state = { cwd: "/moved", variables: { x: "2" } };
  assert.equal((await session.exec("(( x += 1 ))")).exitCode, 0);
  const moved = await session.exec('(( x += $(<value) )); say "$x"');
  assert.deepEqual([moved.exitCode, moved.stdout, moved.stderr], [0, "10\n", ""]);
  const other = createMemoryFuseFileSystem();
  await mkdirFusePath(other, "/other");
  await writeFuseFile(other, "/other/value", new TextEncoder().encode("20"));
  assert.equal((await session.exec("(( x += 1 ))", { fs: other, state: { cwd: "/other", variables: { x: "3" } } })).exitCode, 0);
  const overridden = await session.exec('(( x += $(<value) )); say "$x"', { fs: other });
  assert.deepEqual([overridden.exitCode, overridden.stdout, overridden.stderr], [0, "24\n", ""]);
});

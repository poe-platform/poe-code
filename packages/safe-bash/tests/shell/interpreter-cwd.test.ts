import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, renameFusePath } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";

for (const body of ["bash -c :", "sh -c :", "bash -c 'bash -c :'"]) {
  test(`interpreter launches share the parent cwd lookup: ${body}`, async context => {
    const depth = 48;
    const cwd = "/d".repeat(depth);
    const { fs, shell } = setup({ cwd });
    context.after(() => shell.dispose());
    await mkdirFusePath(fs, cwd, { recursive: true });
    let acquired = 0;
    let forgotten = 0;
    const { lookup, forget } = fs;
    fs.lookup = async (...args) => { const entry = await lookup(...args); acquired++; return entry; };
    fs.forget = async (ino, count) => { await forget(ino, count); forgotten += count; };
    for (const iterations of [1, 100]) {
      acquired = forgotten = 0;
      const result = await shell.exec(`for i in {1..${iterations}}; do ${body} || exit 1; done; say "$i"`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, `${iterations}\n`, ""]);
      assert.equal(forgotten, acquired, "execution must release every lookup");
      assert.equal(acquired, depth, "launch count and nesting must not add cwd walks");
    }
  });
}

test("interpreter directory changes and failures preserve the parent's renamed cwd", async context => {
  const { fs, shell } = setup({ cwd: "/parent" });
  context.after(() => shell.dispose());
  await mkdirFusePath(fs, "/parent/child", { recursive: true });
  await mkdirFusePath(fs, "/replacement");
  shell.commands.register({ name: "relocate", async execute() {
    await renameFusePath(fs, "/parent", "/moved");
    await renameFusePath(fs, "/replacement", "/parent");
    return { exitCode: 0 };
  } });
  const result = await shell.exec("bash -c 'cd child; pwd; sh -c \"cd /; pwd\"; pwd; exit 7'; say $?; pwd; bash -c 'cd missing'; say $?; bash -c 'relocate; pwd -P'; sh -c 'pwd -P'; pwd -P");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "/parent/child\n/\n/parent/child\n7\n/parent\n1\n/moved\n/moved\n/moved\n");
  assert.match(result.stderr, /cd: missing:/);
});

for (const source of ["bash -O invalid -c :", "bash /missing", "bash -c 'if'", "bash -n -c :"]) {
  test(`interpreter startup releases its shared cwd: ${source}`, async context => {
    const { fs, shell } = setup({ cwd: "/work" });
    context.after(() => shell.dispose());
    await mkdirFusePath(fs, "/work");
    let acquired = 0;
    let forgotten = 0;
    const { lookup, forget } = fs;
    fs.lookup = async (...args) => { const entry = await lookup(...args); acquired++; return entry; };
    fs.forget = async (ino, count) => { await forget(ino, count); forgotten += count; };
    const result = await shell.exec(`${source}; pwd -P`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "/work\n");
    assert.equal(forgotten, acquired);
  });
}

test("cancelled interpreter directory changes release shared and child-owned lookups", async context => {
  const { fs, shell } = setup({ cwd: "/work" });
  context.after(() => shell.dispose());
  await mkdirFusePath(fs, "/work/child", { recursive: true });
  let acquired = 0;
  let forgotten = 0;
  const { lookup, forget } = fs;
  fs.lookup = async (...args) => { const entry = await lookup(...args); acquired++; return entry; };
  fs.forget = async (ino, count) => { await forget(ino, count); forgotten += count; };
  const controller = new AbortController();
  const reason = new Error("cancel interpreter cwd");
  shell.commands.register({ name: "cancel", execute() { controller.abort(reason); return { exitCode: 0 }; } });
  await assert.rejects(shell.exec("bash -c 'cd child; sh -c cancel'", { signal: controller.signal }), error => error === reason);
  assert.equal(forgotten, acquired);
  const result = await shell.exec("pwd -P");
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "/work\n", ""]);
});

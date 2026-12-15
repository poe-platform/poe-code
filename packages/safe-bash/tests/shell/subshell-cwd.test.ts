import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, renameFusePath } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";

for (const body of ["( : )", "( ( : ) )"]) test(`pure subshells reuse the parent directory without backend calls: ${body}`, async () => {
  const cwd = "/a/b/c/d";
  const { fs, shell } = setup({ cwd });
  await mkdirFusePath(fs, cwd, { recursive: true });
  const counts = { lookup: 0, getpath: 0, forget: 0 };
  const { lookup, getpath, forget } = fs;
  fs.lookup = async (...args) => { counts.lookup++; return lookup(...args); };
  fs.getpath = async (...args) => { counts.getpath++; return getpath!(...args); };
  fs.forget = async (...args) => { counts.forget++; return forget(...args); };
  try {
    const result = await shell.exec(`for i in {1..100}; do ${body}; done`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal(counts.lookup, 4);
    assert.equal(counts.getpath, 1);
  } finally { await shell.dispose(); }
  assert.equal(counts.forget, counts.lookup);
});

test("subshell directory changes and failures preserve the parent directory identity", async () => {
  const { fs, shell } = setup({ cwd: "/parent" });
  await mkdirFusePath(fs, "/parent/child", { recursive: true });
  shell.commands.register({ name: "move-parent", async execute() {
    await renameFusePath(fs, "/parent", "/moved");
    return { exitCode: 0 };
  } });
  try {
    const result = await shell.exec("( cd child; pwd; ( cd /; pwd ); pwd; exit 7 ); say $?; pwd; ( cd missing ); say $?; ( move-parent; pwd -P ); pwd -P");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "/parent/child\n/\n/parent/child\n7\n/parent\n1\n/moved\n/moved\n");
    assert.match(result.stderr, /cd: missing:/);
  } finally { await shell.dispose(); }
});

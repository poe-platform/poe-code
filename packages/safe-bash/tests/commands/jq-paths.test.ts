import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { Shell, agentCommands, createMemoryFuseFileSystem } from "../../src/index.js";

const cases: readonly [string, string][] = [
  ["[paths(scalars)]", '{"a":[1,2]}\n'],
  ["[paths]", '{"z":[1,{"a":null}],"empty":[],"obj":{}}\n'],
  ["[paths(scalars)]", '[null,false,true,0,"",[],{}]\n'],
  ["[paths]", 'null\nfalse\n42\n"text"\n[]\n{}\n'],
  ["[paths(arrays)]", '{"a":[[],[1]],"b":{}}\n'],
  ["[paths((false,null,true,1))]", '{"a":1}\n'],
  ["[paths(empty)]", '{"a":1}\n'],
  ["[paths(. > 1)]", '[0,1,2,3]\n'],
  ["def f(p): paths(p); [f(numbers)]", '{"a":[1,"s",2]}\n'],
  ["[paths(true)]", '{"2":2,"1":1,"0":0}\n'],
  ['try [paths(error("stop"))] catch .', '{"a":1}\n'],
  ["[paths(scalars)]", '{"a":}\n'],
  // Compilation rejects the arity before reading input; avoid racing its exit
  // with a parent-side stdin write in the native oracle.
  ["paths(true;false)", ""],
];

for (const [filter, stdin] of cases) test(`jq paths matches native: ${filter} ${stdin.trim()}`, async () => {
  const native = spawnSync("jq", ["-c", filter], { input: stdin, encoding: "utf8", env: { ...process.env, LC_ALL: "C" } });
  assert.ifError(native.error);
  assert.equal(native.signal, null);
  assert.notEqual(native.status, null);
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(agentCommands());
  try {
    const actual = await shell.exec(`jq -c '${filter}'`, { stdin });
    assert.deepEqual({ exitCode: actual.exitCode, stdout: actual.stdout, stderr: actual.stderr },
      { exitCode: native.status, stdout: native.stdout, stderr: native.stderr });
  } finally { await shell.dispose(); }
});

test("jq -n with --slurpfile or --rawfile preserves <unknown> inputLocation for runtime errors", async () => {
  const vfs = createMemoryFuseFileSystem();
  await writeFuseFile(vfs, "/foo.json", new TextEncoder().encode("1\n2\n3\n"));
  await writeFuseFile(vfs, "/foo.txt", new TextEncoder().encode("a\nb\n"));
  const shell = new Shell({ fs: vfs, cwd: "/" }).use(agentCommands());
  try {
    for (const flag of ["--slurpfile x foo.json", "--rawfile x foo.txt"]) {
      const res = await shell.exec(`jq -n ${flag} 'error("boom")'`);
      assert.equal(res.exitCode, 5);
      assert.equal(res.stderr, "jq: error (at <unknown>): boom\n");
    }
  } finally { await shell.dispose(); }
});

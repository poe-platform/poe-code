import assert from "node:assert/strict";
import { createHook } from "node:async_hooks";
import { test } from "node:test";
import { Shell, agentCommands, createMemoryFuseFileSystem } from "../../src/index.js";

test("unrelated live turns do not rebuild saved indexed or associative elements", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
  const session = shell.createSession();
  try {
    const counts: number[] = [];
    for (const setup of ["a=(one); declare -A map=([key]=value)", "a=({1..512}); declare -A map; for i in {1..512}; do map[k$i]=$i; done"]) {
      const result = await session.exec(setup);
      assert.equal(result.exitCode, 0, result.stderr);
      const saved = session.state!.arrays!;
      let promises = 0;
      const hook = createHook({ init(_id, type) { if (type === "PROMISE") promises++; } });
      hook.enable();
      try {
        for (let turn = 0; turn < 3; turn++) {
          const next = await session.exec(":");
          assert.equal(next.exitCode, 0, next.stderr);
        }
      } finally { hook.disable(); }
      counts.push(promises);
      assert.equal(session.state!.arrays!.a, saved.a);
      assert.equal(session.state!.arrays!.map, saved.map);
    }
    assert.ok(counts[1]! < counts[0]! + 100, `promise counts grew with saved elements: ${counts}`);
  } finally {
    await session.dispose();
    await shell.dispose();
  }
});

test("reused snapshots preserve order, bytes, isolation and explicit state overrides", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { LC_ALL: "C" } }).use(agentCommands());
  const session = shell.createSession();
  try {
    const first = await session.exec(String.raw`a=([7]=seven [2]=$'\xff'); declare -A map=([2]=two [first]=word [0]=zero)`);
    assert.equal(first.exitCode, 0, first.stderr);
    const saved = session.state!;
    const savedJSON = JSON.stringify(saved);
    assert.equal((await session.exec(":")).exitCode, 0);
    const mutation = await session.exec('a[7]=changed; a+=(tail); unset "map[2]"; map[2]=again; printf "%s\\n" "${!map[@]}" "${map[@]}"');
    assert.equal(mutation.exitCode, 0, mutation.stderr);
    assert.equal(mutation.stdout, "first\n0\n2\nword\nzero\nagain\n");
    assert.equal(JSON.stringify(saved), savedJSON);
    const independent = shell.createSession(saved);
    try {
      const read = 'printf "%q\\n" "${a[@]}"; printf "%s\\n" "${!map[@]}" "${map[@]}"';
      const expected = "$'\\377'\nseven\n2\nfirst\n0\ntwo\nword\nzero\n";
      assert.equal((await independent.exec(read)).stdout, expected);
      assert.equal((await session.exec(read, { state: saved })).stdout, expected);
      session.state = { cwd: "/", arrays: { a: { kind: "indexed", elements: { 1: "override" } } } };
      assert.equal((await session.exec('printf "%s:%s\\n" "${a[@]}" "${#map[@]}"')).stdout, "override:0\n");
    } finally { await independent.dispose(); }
  } finally {
    await session.dispose();
    await shell.dispose();
  }
});

test("saved arrays are checked again when a later turn lowers its limits", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
  const session = shell.createSession();
  try {
    assert.equal((await session.exec("a=({1..128})")).exitCode, 0);
    const saved = session.state!;
    for (const limits of [{ maxExpansionFields: 32 }, { maxExpansionBytes: 64 }]) {
      await assert.rejects(session.exec(":", { limits }), /limit exceeded/);
      session.state = saved;
    }
    assert.equal((await session.exec('echo "${#a[@]} ${a[127]}"')).stdout, "128 128\n");
  } finally {
    await session.dispose();
    await shell.dispose();
  }
});

test("restoring byte variables does not assign derived readonly option variables", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
  try {
    const result = await shell.exec('printf "%q\\n" "$raw"; [[ $SHELLOPTS == *pipefail* ]]', {
      state: {
        cwd: "/",
        variables: { raw: [255], SHELLOPTS: "pipefail", BASHOPTS: "dotglob" },
        options: { pipefail: true, dotglob: true },
        arrays: { a: { kind: "indexed", elements: { 0: "value" } } },
      },
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "$'\\377'\n");
  } finally { await shell.dispose(); }
});

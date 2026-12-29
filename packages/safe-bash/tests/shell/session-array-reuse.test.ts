import assert from "node:assert/strict";
import { createHook } from "node:async_hooks";
import { test } from "node:test";
import { Shell, agentCommands, createMemoryFuseFileSystem } from "../../src/index.js";
import { IndexedBinding } from "../../src/shell/arrays/bindings.js";

test("single-element live reads do not visit or rebuild unrelated saved elements", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(agentCommands());
  const session = shell.createSession();
  const insert = IndexedBinding.prototype.insert;
  const keys = Object.keys;
  const entries = Object.entries;
  const values = Object.values;
  try {
    for (const size of [8, 64]) {
      assert.equal((await session.exec(`a=(${Array.from({ length: size }, (_, i) => `v${i}`).join(" ")})`)).exitCode, 0);
      const saved = session.state!.arrays!.a!;
      let unrelatedInserts = 0;
      let traversals = 0;
      context.mock.method(IndexedBinding.prototype, "insert", function (this: IndexedBinding, ...args: Parameters<typeof insert>) {
        if (args[0] > 0 && args[0] !== size - 1) unrelatedInserts++;
        return insert.apply(this, args);
      });
      context.mock.method(Object, "keys", (object: object) => { if (object === saved.elements) traversals++; return keys(object); });
      context.mock.method(Object, "entries", (object: object) => { if (object === saved.elements) traversals++; return entries(object); });
      context.mock.method(Object, "values", (object: object) => { if (object === saved.elements) traversals++; return values(object); });
      try {
        for (let turn = 0; turn < 3; turn++) {
          const result = await session.exec('printf "%s\\n" "${a[0]}" "${a[-1]}" "${a[1000]-missing}"');
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(result.stderr, "");
          assert.equal(result.stdout, `v0\nv${size - 1}\nmissing\n`);
          assert.equal(session.state!.arrays!.a, saved);
        }
        assert.equal(unrelatedInserts, 0, `unrelated inserts for ${size} entries`);
        assert.equal(traversals, 0, `snapshot traversals for ${size} entries`);
      } finally { context.mock.restoreAll(); }
    }
  } finally {
    await session.dispose();
    await shell.dispose();
    await fs.destroy();
  }
});

test("partial live reads preserve sparse byte snapshots through mutation and JSON restoration", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, env: { LC_ALL: "C" } }).use(agentCommands());
  const session = shell.createSession();
  try {
    const setup = await session.exec(String.raw`a=([2]=$'\xff' [7]=seven [9007199254740993]=huge)`);
    assert.equal(setup.exitCode, 0, setup.stderr);
    const saved = session.state!;
    const serialized = JSON.stringify(saved);
    for (const state of [saved, JSON.parse(serialized)]) {
      session.state = state;
      const result = await session.exec('printf "%q\\n" "${a[2]}" "${a[2]}"; a[7]=changed; a+=(tail); unset "a[2]"; printf "%s\\n" "${!a[@]}" "${a[@]}"');
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "$'\\377'\n$'\\377'\n7\n9007199254740993\n9007199254740994\nchanged\nhuge\ntail\n");
      assert.equal(JSON.stringify(saved), serialized);
    }
    session.state = saved;
    const isolated = await session.exec('printf "%q\\n" "${a[2]}"; (a[2]=child); f() { local -a a=(local); printf "%s\\n" "${a[0]}"; }; f; printf "%q\\n" "${a[2]}"; a=(); printf "%s\\n" "${#a[@]}"');
    assert.equal(isolated.exitCode, 0, isolated.stderr);
    assert.equal(isolated.stderr, "");
    assert.equal(isolated.stdout, "$'\\377'\nlocal\n$'\\377'\n0\n");
    assert.equal(JSON.stringify(saved), serialized);
  } finally {
    await session.dispose();
    await shell.dispose();
    await fs.destroy();
  }
});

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

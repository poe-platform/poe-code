import assert from "node:assert/strict";
import { test } from "node:test";
import { Shell, agentCommands, createMemoryFuseFileSystem } from "../../src/index.js";

test("unchanged session turns do not enumerate retained scalar bindings", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
  const session = shell.createSession();
  try {
    const counts: number[] = [];
    for (const size of [10, 512]) {
      const setup = await session.exec(Array.from({ length: size }, (_, index) => `item${index}=ok`).join(" "));
      assert.equal(setup.exitCode, 0, setup.stderr);
      let visits = 0;
      const entries = Object.entries;
      Object.entries = (object: object) => {
        const result = entries(object);
        if ("item0" in object && object.item0 === "ok") visits += result.length;
        return result;
      };
      try {
        for (let turn = 0; turn < 3; turn++) {
          const result = await session.exec(":");
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(result.stdout, "");
          assert.equal(result.stderr, "");
        }
        const changed = await session.exec('item1=changed; unset item2; echo "$item1:${item2-missing}"');
        assert.equal(changed.stdout, "changed:missing\n");
        assert.equal(changed.exitCode, 0, changed.stderr);
      } finally { Object.entries = entries; }
      counts.push(visits);
      const read = await session.exec(`echo "$item0 $item${size - 1}"`);
      assert.equal(read.stdout, "ok ok\n");
      assert.equal(read.exitCode, 0, read.stderr);
    }
    assert.ok(counts[1]! <= counts[0]! + 100, `scalar enumeration grew with retained bindings: ${counts}`);
  } finally {
    await session.dispose();
    await shell.dispose();
  }
});

test("shared scalars isolate saved turns, mutations and explicit state and env overrides", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { INITIAL: "default" } }).use(agentCommands());
  const session = shell.createSession();
  try {
    const first = await session.exec("item0=ok item1=ok; unset INITIAL IFS; set -o pipefail");
    assert.equal(first.exitCode, 0, first.stderr);
    const saved = first.state!;
    // Keep the snapshot unread until after mutations, including compaction of
    // the scalar store, to exercise the live sharing path.
    const changed = await session.exec(`item0=changed; unset item1; ${Array.from({ length: 80 }, (_, index) => `added${index}=new`).join(" ")}`);
    assert.equal(changed.exitCode, 0, changed.stderr);
    const read = 'echo "$item0:${item1-missing}:${INITIAL-missing}:${IFS-missing}:${added79-missing}"';
    assert.equal((await session.exec(read)).stdout, "changed:missing:missing:missing:new\n");
    const independent = shell.createSession(saved);
    try {
      assert.equal((await independent.exec(read)).stdout, "ok:ok:missing:missing:missing\n");
      const override = await session.exec(read, { state: saved, env: { item0: "env" } });
      assert.equal(override.stdout, "env:ok:missing:missing:missing\n");
      assert.ok(override.state!.exported!.includes("item0"));
    } finally { await independent.dispose(); }
    assert.equal(saved.variables!.item0, "ok");
    assert.equal(saved.variables!.item1, "ok");
    assert.equal(saved.variables!.added79, undefined);
    assert.ok(String(saved.variables!.SHELLOPTS).includes("pipefail"));
    const portable = JSON.parse(JSON.stringify(saved));
    session.state = portable;
    assert.equal((await session.exec(read)).stdout, "ok:ok:missing:missing:missing\n");
    session.state = { cwd: "/", variables: { item0: "partial" } };
    assert.equal((await session.exec('echo "$item0:$INITIAL:${IFS+set}"')).stdout, "partial:default:set\n");
  } finally {
    await session.dispose();
    await shell.dispose();
  }
});

test("public snapshots and callbacks remain editable independent scalar dictionaries", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
  const session = shell.createSession();
  try {
    const setup = await session.exec("item=original");
    const saved = setup.state!;
    const result = await session.exec("item=changed", {
      onState(state, result) {
        assert.equal(state, result.state);
        assert.equal(state.variables!.item, "changed");
        Object.assign(state.variables!, { item: "callback" });
      },
    });
    assert.equal(result.state!.variables!.item, "callback");
    assert.equal((await session.exec('echo "$item"')).stdout, "callback\n");
    assert.equal(saved.variables!.item, "original");
    Object.assign(saved.variables!, { item: "edited" });
    assert.equal((await session.exec('echo "$item"', { state: saved })).stdout, "edited\n");
    const replaced = (await session.exec("item=replace")).state!;
    Object.defineProperty(replaced, "variables", { value: { item: "replacement" } });
    assert.equal((await session.exec('echo "$item"')).stdout, "replacement\n");
    const assigned = (await session.exec("item=assign")).state!;
    Object.assign(assigned, { variables: { item: "assigned" } });
    assert.equal((await session.exec('echo "$item"')).stdout, "assigned\n");
    const frozen = Object.freeze((await session.exec("item=frozen")).state!);
    assert.equal(frozen.variables!.item, "frozen");
    assert.equal((await session.exec('echo "$item"', { state: frozen })).stdout, "frozen\n");
  } finally {
    await session.dispose();
    await shell.dispose();
  }
});

test("scalar snapshots preserve byte positionals and option accessors during restore", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { LC_ALL: "C" } }).use(agentCommands());
  const session = shell.createSession();
  try {
    const first = await session.exec(String.raw`item=ok; set -- $'\xff'; set -o pipefail`);
    assert.equal(first.exitCode, 0, first.stderr);
    const saved = first.state!;
    const restored = await session.exec(String.raw`printf '%s:%q\n' "$item" "$1"; [[ $SHELLOPTS == *pipefail* ]]`);
    assert.equal(restored.exitCode, 0, restored.stderr);
    assert.equal(restored.stdout, "ok:$'\\377'\n");
    await assert.rejects(session.exec(":", { state: saved, limits: { maxExpansionBytes: 0 } }), /maxExpansionBytes/);
  } finally {
    await session.dispose();
    await shell.dispose();
  }
});

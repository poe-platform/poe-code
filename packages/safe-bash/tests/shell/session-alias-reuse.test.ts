import assert from "node:assert/strict";
import { test } from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

for (const maxExpansionBytes of [Infinity, 64_000]) {
  test(`idle session turns do not enumerate inactive aliases (budget ${maxExpansionBytes})`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() });
    context.after(() => shell.dispose());
    const session = shell.createSession({
      cwd: "/",
      aliases: Object.fromEntries(Array.from({ length: 1000 }, (_, index) => [`tool${index}`, "echo"])),
      options: { expand_aliases: false },
    });
    const limits = { maxExpansionBytes };
    assert.equal((await session.exec(":", { limits })).exitCode, 0);
    let visits = 0;
    const entries = Object.entries;
    const iterate = Map.prototype[Symbol.iterator];
    Object.entries = (object: object) => {
      const result = entries(object);
      if ("tool0" in object) visits += result.length;
      return result;
    };
    Map.prototype[Symbol.iterator] = function (this: Map<string, string>) {
      if (this.get("tool0") === "echo") visits += this.size;
      return iterate.call(this);
    };
    try {
      for (let turn = 0; turn < 3; turn++) {
        const result = await session.exec(":", { limits });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stdout, "");
        assert.equal(result.stderr, "");
      }
    } finally {
      Object.entries = entries;
      Map.prototype[Symbol.iterator] = iterate;
    }
    assert.equal(visits, 0, "unchanged turns must not walk the alias table");
    assert.equal((await session.exec("alias tool1")).stdout, "alias tool1='echo'\n");
  });
}

test("alias mutations preserve unread snapshots and take effect when expansion is enabled", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  for (const command of basicCommands()) shell.register(command);
  context.after(() => shell.dispose());
  const session = shell.createSession();
  const saved = (await session.exec("shopt -u expand_aliases; alias tool='echo original' removed='echo removed'")).state!;
  assert.equal((await session.exec(":")).exitCode, 0);
  assert.equal((await session.exec("alias tool='echo changed'; unalias removed; shopt -s expand_aliases")).exitCode, 0);
  assert.equal((await session.exec("tool")).stdout, "changed\n");
  assert.equal((await session.exec("alias removed")).exitCode, 1);
  const beforeClear = session.state!;
  assert.equal((await session.exec("unalias -a")).exitCode, 0);
  assert.deepEqual((await session.exec(":")).state!.aliases, {});
  assert.deepEqual(beforeClear.aliases, { tool: "echo changed" });
  const restored = shell.createSession(saved);
  assert.equal((await restored.exec("shopt -s expand_aliases")).exitCode, 0);
  assert.equal((await restored.exec("tool; removed")).stdout, "original\nremoved\n");
  assert.deepEqual(saved.aliases, { tool: "echo original", removed: "echo removed" });
});

test("public alias snapshots are editable and isolated across turns", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());
  const session = shell.createSession();
  const saved = (await session.exec("alias tool=original")).state!;
  await session.exec(":");
  Object.assign(saved.aliases!, { tool: "edited" });
  assert.equal((await session.exec("alias tool")).stdout, "alias tool='original'\n");
  assert.equal((await session.exec("alias tool", { state: saved })).stdout, "alias tool='edited'\n");
  const result = await session.exec("alias tool=changed", {
    onState(state) { Object.assign(state.aliases!, { tool: "callback" }); },
  });
  assert.equal((await session.exec("alias tool")).stdout, "alias tool='callback'\n");
  const portable = JSON.parse(JSON.stringify(result.state));
  assert.deepEqual(portable.aliases, { tool: "callback" });
  assert.equal((await session.exec("alias tool", { state: portable })).stdout, "alias tool='callback'\n");
  Object.assign(session.state!, { aliases: { tool: "assigned" } });
  assert.equal((await session.exec("alias tool")).stdout, "alias tool='assigned'\n");
  Object.defineProperty(session.state!, "aliases", { value: { tool: "defined" } });
  assert.equal((await session.exec("alias tool")).stdout, "alias tool='defined'\n");
  const frozen = Object.freeze(session.state!);
  assert.deepEqual(frozen.aliases, { tool: "defined" });
  assert.equal((await session.exec("alias tool", { state: frozen })).stdout, "alias tool='defined'\n");
});

test("external and retained aliases enforce byte budgets after edits and mutations", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());
  const initial = { cwd: "/", aliases: { tool: "é".repeat(2048) } };
  const session = shell.createSession(initial);
  const limits = { maxExpansionBytes: 8192 };
  await assert.rejects(session.exec(":", { limits: { maxExpansionBytes: 4096 } }), /maxExpansionBytes/);
  assert.equal((await session.exec(":", { limits })).exitCode, 0);
  assert.equal((await session.exec(":", { limits })).exitCode, 0);
  const saved = session.state!;
  await assert.rejects(session.exec(":", { limits: { maxExpansionBytes: 4096 } }), /maxExpansionBytes/);
  Object.assign(saved.aliases!, { tool: "é".repeat(4096) });
  await assert.rejects(session.exec(":", { state: saved, limits }), /maxExpansionBytes/);
  assert.equal((await session.exec(":", { state: initial, limits })).exitCode, 0);
  assert.equal((await session.exec(`alias tool='${"é".repeat(4096)}'`)).exitCode, 0);
  await assert.rejects(session.exec(":", { limits }), /maxExpansionBytes/);
  assert.equal((await session.exec("unalias -a")).exitCode, 0);
  assert.equal((await session.exec(":", { limits })).exitCode, 0);
  assert.equal((await session.exec(`alias tool='${"é".repeat(4096)}'`, { state: initial })).exitCode, 0);
  await assert.rejects(session.exec(":", { limits }), /maxExpansionBytes/);
});

test("tracked state and subshell mutations leave retained aliases independent", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());
  const session = shell.createSession();
  const saved = (await session.exec("values=(one two); alias tool=original")).state!;
  assert.equal((await session.exec("(alias tool=child); alias tool")).stdout, "alias tool='original'\n");
  assert.equal((await session.exec("alias tool=parent")).exitCode, 0);
  assert.equal((await session.exec("alias tool")).stdout, "alias tool='parent'\n");
  assert.equal((await session.exec("alias tool", { state: saved })).stdout, "alias tool='original'\n");
  assert.deepEqual(saved.aliases, { tool: "original" });
});

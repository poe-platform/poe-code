import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

for (const maxExpansionBytes of [Infinity, 64_000]) {
  const limits = { maxExpansionBytes };
  test(`idle session turns do not traverse retained command hashes (${Number.isFinite(maxExpansionBytes) ? "finite" : "unlimited"} budget)`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() });
    context.after(() => shell.dispose());
    const session = shell.createSession();
    assert.equal((await session.exec("hash -p /job tool{1..1000}")).exitCode, 0);
    assert.equal((await session.exec(":", { limits })).exitCode, 0);
    let visits = 0;
    const entries = Object.entries;
    const iterate = Map.prototype[Symbol.iterator];
    Object.entries = (object: object) => {
      const result = entries(object);
      if ("tool1" in object) visits += result.length;
      return result;
    };
    Map.prototype[Symbol.iterator] = function (this: Map<string, { path?: string }>) {
      if (this.get("tool1")?.path === "/job") visits += this.size;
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
    assert.equal(visits, 0, "unchanged session turns must not walk the hash table");
    assert.equal((await session.exec("hash -t tool1000")).stdout, "/job\n");
  });
}

for (const [mutation, entry] of [
  ["hash -p /other tool", { path: "/other", hits: 0 }],
  ["hash -d tool", undefined],
  ["hash -r", undefined],
  ["PATH=$PATH", undefined],
  ["unset PATH", undefined],
  ["tool", { path: "/job", hits: 1 }],
  ["tool >output", { path: "/job", hits: 1 }],
] as const) {
  test(`session hash mutations preserve earlier unread snapshots: ${mutation}`, async context => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/job", new TextEncoder().encode(":"), { mode: 0o755 });
    const shell = new Shell({ fs, env: { PATH: "/bin" } });
    context.after(() => shell.dispose());
    const session = shell.createSession();
    const saved = (await session.exec("hash -p /job tool")).state!;
    assert.equal((await session.exec(":")).exitCode, 0);
    const changed = await session.exec(mutation);
    assert.equal(changed.exitCode, 0, changed.stderr);
    // Read only after another turn to exercise sharing across both boundaries.
    const next = await session.exec(":");
    assert.deepEqual(next.state!.hashedCommands!.tool, entry);
    const independent = shell.createSession(saved);
    assert.equal((await independent.exec("hash -t tool")).stdout, "/job\n");
    assert.deepEqual(saved.hashedCommands, { tool: { path: "/job", hits: 0 } });
  });
}

test("public hash snapshots remain editable and isolated from other turns", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());
  const session = shell.createSession();
  const saved = (await session.exec("hash -p /job tool")).state!;
  await session.exec(":");
  Object.assign(saved.hashedCommands!.tool!, { path: "/edited", hits: 7 });
  assert.equal((await session.exec("hash -t tool")).stdout, "/job\n");
  assert.equal((await session.exec("hash -t tool", { state: saved })).stdout, "/edited\n");
  const result = await session.exec("hash -p /callback tool", {
    onState(state) { Object.assign(state!.hashedCommands!.tool!, { path: "/hook" }); },
  });
  assert.equal((await session.exec("hash -t tool")).stdout, "/hook\n");
  const portable = JSON.parse(JSON.stringify(result.state));
  assert.deepEqual(portable.hashedCommands, { tool: { path: "/hook", hits: 0 } });
  assert.equal((await session.exec("hash -t tool", { state: portable })).stdout, "/hook\n");
  Object.assign(session.state!, { hashedCommands: { tool: { path: "/assigned", hits: 0 } } });
  assert.equal((await session.exec("hash -t tool")).stdout, "/assigned\n");
  Object.defineProperty(session.state!, "hashedCommands", { value: { tool: { path: "/defined", hits: 0 } } });
  assert.equal((await session.exec("hash -t tool")).stdout, "/defined\n");
  const frozen = Object.freeze(session.state!);
  assert.deepEqual(frozen.hashedCommands, { tool: { path: "/defined", hits: 0 } });
  assert.equal((await session.exec("hash -t tool", { state: frozen })).stdout, "/defined\n");
});

test("reused hash tables enforce lower byte budgets and honor explicit PATH overrides", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());
  const session = shell.createSession();
  const path = `/${"é".repeat(512)}`;
  assert.equal((await session.exec(`hash -p ${path} tool{1..100}`)).exitCode, 0);
  for (let turn = 0; turn < 2; turn++) {
    assert.equal((await session.exec(":", { limits: { maxExpansionBytes: 128_000 } })).exitCode, 0);
  }
  const saved = session.state!;
  await assert.rejects(session.exec(":", { limits: { maxExpansionBytes: 64_000 } }), /maxExpansionBytes/);
  assert.equal((await session.exec("hash -t tool100", { state: saved })).stdout, `${path}\n`);
  Object.assign(saved.hashedCommands!, { tool101: { path: "/edited", hits: 0 } });
  await assert.rejects(session.exec(":", { state: saved, limits: { maxExpansionBytes: 64_000 } }), /maxExpansionBytes/);
  const overridden = await session.exec(":", { state: saved, env: { PATH: "/other" }, limits: { maxExpansionBytes: 64_000 } });
  assert.equal(overridden.exitCode, 0, overridden.stderr);
  assert.deepEqual(overridden.state!.hashedCommands, {});
});

test("hash mutations invalidate the cached byte count", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());
  const session = shell.createSession();
  assert.equal((await session.exec("hash -p /job tool")).exitCode, 0);
  assert.equal((await session.exec(":", { limits: { maxExpansionBytes: 64_000 } })).exitCode, 0);
  assert.equal((await session.exec(`hash -p /${"x".repeat(1024)} tool{1..100}`)).exitCode, 0);
  await assert.rejects(session.exec(":", { limits: { maxExpansionBytes: 64_000 } }), /maxExpansionBytes/);
});

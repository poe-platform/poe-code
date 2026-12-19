import assert from "node:assert/strict";
import { test } from "node:test";
import { Shell, agentCommands, createMemoryFuseFileSystem } from "../../src/index.js";

for (const maxExpansionBytes of [Infinity, 64_000]) {
  test(`idle session turns do not traverse retained arguments (${maxExpansionBytes} bytes)`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
    context.after(() => shell.dispose());
    const session = shell.createSession();
    assert.equal((await session.exec("set -- tool{1..1000}")).exitCode, 0);
    const limits = { maxExpansionBytes };
    assert.equal((await session.exec(":", { limits })).exitCode, 0);
    let visits = 0;
    const iterate = Array.prototype[Symbol.iterator];
    const slice = Array.prototype.slice;
    Array.prototype[Symbol.iterator] = function (this: string[]) {
      if (this[0] === "tool1") visits += this.length;
      return iterate.call(this);
    };
    Array.prototype.slice = function (this: string[], start?: number, end?: number) {
      if (this[0] === "tool1") visits += this.length;
      return slice.call(this, start, end);
    };
    try {
      for (let turn = 0; turn < 3; turn++) {
        const result = await session.exec(":", { limits });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stdout, "");
        assert.equal(result.stderr, "");
      }
    } finally {
      Array.prototype[Symbol.iterator] = iterate;
      Array.prototype.slice = slice;
    }
    assert.equal(visits, 0, "unchanged turns must not walk or copy the argument list");
    assert.equal((await session.exec('echo "$#:$1:${1000}"')).stdout, "1000:tool1:tool1000\n");
  });
}

test("set and both shift paths preserve earlier unread argument snapshots", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
  context.after(() => shell.dispose());
  const session = shell.createSession();
  const saved = (await session.exec('set -- alpha "beta gamma" "" delta epsilon')).state!;
  assert.equal((await session.exec(":")).exitCode, 0);
  const shifted = (await session.exec("shift")).state!;
  assert.equal((await session.exec('printf "<%s>\\n" "$@"')).stdout, "<beta gamma>\n<>\n<delta>\n<epsilon>\n");
  assert.equal((await session.exec("shift 3")).exitCode, 0);
  assert.equal((await session.exec('echo "$#:$1"')).stdout, "1:epsilon\n");
  assert.equal((await session.exec("set -- changed")).exitCode, 0);
  assert.equal((await session.exec('echo "$#:$1"')).stdout, "1:changed\n");
  const independent = shell.createSession(saved);
  assert.equal((await independent.exec('echo "$#:$1"')).stdout, "5:alpha\n");
  assert.deepEqual(saved.positionalParams, ["alpha", "beta gamma", "", "delta", "epsilon"]);
  assert.deepEqual(shifted.positionalParams, ["beta gamma", "", "delta", "epsilon"]);
  assert.equal((await session.exec("set --")).exitCode, 0);
  assert.equal((await session.exec('echo "$#"')).stdout, "0\n");
});

test("public positional snapshots remain editable and isolated across turns", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
  context.after(() => shell.dispose());
  const session = shell.createSession();
  const saved = (await session.exec("set -- original")).state!;
  await session.exec(":");
  Object.assign(saved.positionalParams!, { 0: "edited" });
  assert.equal((await session.exec('echo "$1"')).stdout, "original\n");
  assert.equal((await session.exec('echo "$1"', { state: saved })).stdout, "edited\n");
  const result = await session.exec("set -- changed", {
    onState(state) { Object.assign(state.positionalParams!, { 0: "callback" }); },
  });
  assert.equal((await session.exec('echo "$1"')).stdout, "callback\n");
  const portable = JSON.parse(JSON.stringify(result.state));
  assert.equal((await session.exec('echo "$1"', { state: portable })).stdout, "callback\n");
  Object.assign(session.state!, { positionalParams: ["assigned"] });
  assert.equal((await session.exec('echo "$1"')).stdout, "assigned\n");
  Object.defineProperty(session.state!, "positionalParams", { value: ["defined"] });
  assert.equal((await session.exec('echo "$1"')).stdout, "defined\n");
  const frozen = Object.freeze(session.state!);
  assert.deepEqual(frozen.positionalParams, ["defined"]);
  assert.equal((await session.exec('echo "$1"', { state: frozen })).stdout, "defined\n");
});

test("argument byte totals honor changed limits, shifted arguments and edited supplied state", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
  context.after(() => shell.dispose());
  const session = shell.createSession();
  const large = "é".repeat(1024);
  const saved = (await session.exec(`set -- '${large}' small tail`)).state!;
  assert.equal((await session.exec(":", { limits: { maxExpansionBytes: 4096 } })).exitCode, 0);
  await assert.rejects(session.exec(":", { limits: { maxExpansionBytes: 2048 } }), /maxExpansionBytes/);
  assert.equal((await session.exec("shift", { state: saved })).exitCode, 0);
  assert.equal((await session.exec(":", { limits: { maxExpansionBytes: 32 } })).exitCode, 0);
  await assert.rejects(session.exec(":", { state: saved, limits: { maxExpansionBytes: 2048 } }), /maxExpansionBytes/);
  const edited = (await session.exec("set -- small", { state: saved })).state!;
  Object.assign(edited.positionalParams!, { 0: large });
  await assert.rejects(session.exec(":", { state: edited, limits: { maxExpansionBytes: 1024 } }), /maxExpansionBytes/);
  await assert.rejects(session.exec(":", { state: { cwd: "/", positionalParams: [large] }, limits: { maxExpansionBytes: 1024 } }), /maxExpansionBytes/);
  assert.equal((await session.exec("set -- small", { state: saved })).exitCode, 0);
  assert.equal((await session.exec(`set -- '${large}'`)).exitCode, 0);
  await assert.rejects(session.exec(":", { limits: { maxExpansionBytes: 1024 } }), /maxExpansionBytes/);
});

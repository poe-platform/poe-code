import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { ShellLimitError } from "../../src/shell/index.js";
import { setup } from "./helpers.js";

for (const source of [
  "hold & hold & hold & hold & effect $(effect) > /blocked &",
  "hold & hold & hold & (hold & effect $(effect) > /blocked & wait)",
  "hold & hold & hold & value=$(hold & effect $(effect) > /blocked & wait)",
  "hold & hold & hold & sh -c 'hold & effect $(effect) > /blocked & wait'",
  "hold & hold & hold & f() { hold & effect $(effect) > /blocked & wait; }; f",
  "hold & hold & hold & { hold & effect $(effect) > /blocked & wait; } | pass",
  "hold & hold & hold & { effect $(effect) > /blocked & wait; } &",
]) {
  test(`background limit is shared across nested scopes: ${source}`, async () => {
    const { shell, commands, fs } = setup({ backgroundJobs: true, limits: { maxBackgroundJobs: 4 } });
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let effects = 0;
    commands.register({ name: "hold", execute: async () => { await gate; return { exitCode: 0 }; } });
    commands.register({ name: "effect", execute: () => { effects++; return { exitCode: 0 }; } });
    try {
      const rejected = assert.rejects(shell.exec(source), error => error instanceof ShellLimitError && error.limit === "maxBackgroundJobs");
      await new Promise<void>(resolve => setImmediate(resolve));
      release();
      await rejected;
      assert.equal(effects, 0, "refused jobs must not expand arguments or execute commands");
      await assert.rejects(readFuseFile(fs, "/blocked"), { code: "ENOENT" });
    } finally { release(); await shell.dispose(); }
  });
}

test("background slots are reused before wait consumes retained exit statuses", async () => {
  const { shell, commands } = setup({ backgroundJobs: true, limits: { maxBackgroundJobs: 1 } });
  commands.register({ name: "checkpoint", execute: async () => {
    await new Promise<void>(resolve => setImmediate(resolve));
    return { exitCode: 0 };
  } });
  try {
    const result = await shell.exec("status 7 & first=$!; checkpoint; status 9 & second=$!; wait $first; say $?; wait $second; say $?");
    assert.equal(result.stdout, "7\n9\n");
    assert.equal(result.stderr, "");
  } finally { await shell.dispose(); }
});

test("four background jobs can run together and still share output budgets", async () => {
  const { shell, commands } = setup({ backgroundJobs: true, limits: { maxBackgroundJobs: 4 } });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let started = 0;
  commands.register({ name: "hold", execute: async () => { started++; await gate; return { exitCode: 0 }; } });
  try {
    const result = shell.exec("hold & hold & hold & hold & wait");
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(started, 4);
    release();
    assert.equal((await result).exitCode, 0);
    await assert.rejects(shell.exec("say aa & say bb & wait", { limits: { maxOutputBytes: 3 } }),
      error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
  } finally { release(); await shell.dispose(); }
});

test("background cleanup keeps its slot occupied until it finishes", async () => {
  const { shell, commands } = setup({ backgroundJobs: true, limits: { maxBackgroundJobs: 1 } });
  let started!: () => void;
  const cleaning = new Promise<void>(resolve => { started = resolve; });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let effects = 0;
  commands.register({ name: "clean", execute: context => {
    context.registerCleanup?.(async () => { started(); await gate; });
    return { exitCode: 0 };
  } });
  commands.register({ name: "cleaning", execute: async () => { await cleaning; return { exitCode: 0 }; } });
  commands.register({ name: "effect", execute: () => { effects++; return { exitCode: 0 }; } });
  try {
    const rejected = assert.rejects(shell.exec("clean & cleaning; effect &"), error => error instanceof ShellLimitError && error.limit === "maxBackgroundJobs");
    await cleaning;
    await new Promise<void>(resolve => setImmediate(resolve));
    release();
    await rejected;
    assert.equal(effects, 0);
  } finally { release(); await shell.dispose(); }
});

test("terminated jobs release slots after cleanup and retain their wait status", async () => {
  const { shell, commands } = setup({ backgroundJobs: true, limits: { maxBackgroundJobs: 1 } });
  let cleaned = 0;
  commands.register({ name: "hold", execute: async context => {
    context.registerCleanup?.(() => { cleaned++; });
    await new Promise<void>(resolve => {
      if (context.signal.aborted) resolve();
      else context.signal.addEventListener("abort", () => resolve(), { once: true });
    });
    return { exitCode: 0 };
  } });
  try {
    const result = await shell.exec("hold & first=$!; kill $first; wait $first; say $?; status 9 & wait $!; say $?");
    assert.equal(result.stdout, "143\n9\n");
    assert.equal(cleaned, 1);
  } finally { await shell.dispose(); }
});

test("background limit is opt-in, accepts zero, and supports execution overrides", async () => {
  const { shell } = setup({ backgroundJobs: true, limits: { maxBackgroundJobs: 0 } });
  try {
    await assert.rejects(shell.exec("true &"), error => error instanceof ShellLimitError && error.limit === "maxBackgroundJobs");
    assert.equal((await shell.exec("true")).exitCode, 0);
    assert.equal((await shell.exec("status 7 & wait $!", { limits: { maxBackgroundJobs: 1 } })).exitCode, 7);
    assert.equal((await shell.exec("true & true & true & true & true & wait", { limits: { maxBackgroundJobs: Infinity } })).exitCode, 0);
    for (const value of [-1, 0.5, NaN]) {
      await assert.rejects(shell.exec("true", { limits: { maxBackgroundJobs: value } }), RangeError);
    }
  } finally { await shell.dispose(); }
  const unlimited = setup({ backgroundJobs: true }).shell;
  try { assert.equal((await unlimited.exec("true & true & true & true & true & wait")).exitCode, 0); }
  finally { await unlimited.dispose(); }
});

test("concurrent executions have separate limits and ordinary exec drains disowned jobs", async () => {
  const { shell, commands } = setup({ backgroundJobs: true, limits: { maxBackgroundJobs: 1 } });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let started = 0;
  let settled = 0;
  commands.register({ name: "hold", execute: async () => { started++; await gate; return { exitCode: 0 }; } });
  try {
    const first = shell.exec("hold & disown").then(result => { settled++; return result; });
    const second = shell.exec("hold & wait").then(result => { settled++; return result; });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(started, 2);
    assert.equal(settled, 0);
    release();
    assert.equal((await first).exitCode, 0);
    assert.equal((await second).exitCode, 0);
  } finally { release(); await shell.dispose(); }
});

test("disown does not release a running job's slot", async () => {
  const { shell, commands } = setup({ backgroundJobs: true, limits: { maxBackgroundJobs: 1 } });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  commands.register({ name: "hold", execute: async () => { await gate; return { exitCode: 0 }; } });
  try {
    const rejected = assert.rejects(shell.exec("hold & disown; true &"), error => error instanceof ShellLimitError && error.limit === "maxBackgroundJobs");
    await new Promise<void>(resolve => setImmediate(resolve));
    release();
    await rejected;
  } finally { release(); await shell.dispose(); }
});

test("session turns keep separate execution limits and cross-turn wait statuses", async () => {
  const { shell, commands } = setup({ backgroundJobs: true, limits: { maxBackgroundJobs: 1 } });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  commands.register({ name: "hold", execute: async () => { await gate; return { exitCode: 7 }; } });
  try {
    const session = shell.createSession();
    await session.exec("hold & first=$!");
    await session.exec("hold & second=$!");
    release();
    assert.equal((await session.exec("wait $first; say $?; wait $second; say $?")).stdout, "7\n7\n");
  } finally { release(); await shell.dispose(); }
});

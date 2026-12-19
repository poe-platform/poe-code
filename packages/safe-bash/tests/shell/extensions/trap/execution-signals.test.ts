import assert from "node:assert/strict";
import test from "node:test";
import { Shell, createMemoryFuseFileSystem } from "../../../../src/core.js";
import { basicCommands } from "../../../../src/commands/basic.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

test("active DEBUG traps keep signal composition bounded while delivering every action", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());
  for (const command of basicCommands()) shell.register(command);
  const any = AbortSignal.any;
  let compositions = 0;
  context.mock.method(AbortSignal, "any", (signals: AbortSignal[]) => {
    compositions++;
    return any(signals);
  });
  const counts: number[] = [];
  for (const iterations of [8, 64]) {
    compositions = 0;
    const result = await shell.exec(`hits=0; trap '((hits+=1))' DEBUG; for i in {1..${iterations}}; do :; done; trap - DEBUG; echo "$i $hits"`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `${iterations} ${2 * iterations + 1}\n`);
    counts.push(compositions);
  }
  assert.equal(counts[1], counts[0], `compositions grew with DEBUG events: ${counts.join(", ")}`);
});

test("DEBUG actions can replace, remove and reinstall themselves", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());
  for (const command of basicCommands()) shell.register(command);
  const result = await shell.exec(`hits=0; trap '((hits+=1)); trap "((hits+=10))" DEBUG' DEBUG; :; :; trap - DEBUG; :; trap '((hits+=100)); trap - DEBUG' DEBUG; :; :; echo "$hits"`);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "121\n");
});

test("custom event contexts keep independent abort listeners", async context => {
  const controller = new AbortController();
  const reason = new Error("cancel custom events");
  const observed: { signal: AbortSignal; aborted: boolean }[] = [];
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), extensions: [0, 1].map(index => ({
    name: `observer-${index}`,
    create: () => ({ builtins: [], event(event, invocation) {
      if (event !== "command") return;
      const entry = { signal: invocation.signal, aborted: false };
      observed.push(entry);
      invocation.signal.addEventListener("abort", event => {
        event.stopImmediatePropagation();
        entry.aborted = true;
      }, { once: true });
    } }),
  })) });
  context.after(() => shell.dispose());
  shell.register({ name: "cancel", execute() { controller.abort(reason); return { exitCode: 0 }; } });
  await assert.rejects(shell.exec(":; cancel", { signal: controller.signal }), error => error === reason);
  assert.ok(observed.length >= 4);
  assert.equal(new Set(observed.map(entry => entry.signal)).size, observed.length);
  for (const entry of observed) {
    assert.equal(entry.aborted, true);
    assert.equal(entry.signal.reason, reason);
  }
});

test("cancelling an active DEBUG command leaves concurrent and subsequent shells independent", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  const other = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => Promise.all([shell.dispose(), other.dispose()]));
  for (const command of basicCommands()) other.register(command);
  const any = AbortSignal.any;
  const signals: AbortSignal[] = [];
  context.mock.method(AbortSignal, "any", (inputs: AbortSignal[]) => {
    const signal = any(inputs);
    signals.push(signal);
    return signal;
  });
  const entered = deferred();
  shell.register({ name: "hold", execute({ signal }) {
    entered.resolve();
    return new Promise<never>((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  } });
  const controller = new AbortController();
  const reason = new Error("cancel DEBUG command");
  const pending = shell.exec("trap 'hold' DEBUG; :", { signal: controller.signal });
  const rejected = assert.rejects(pending, error => error === reason);
  await entered.promise;
  const active = signals.filter(signal => !signal.aborted);
  assert.ok(active.length > 0);
  const independent = other.exec(`hits=0; trap '((hits+=1))' DEBUG; for i in {1..8}; do :; done; trap - DEBUG; echo "$hits"`);
  controller.abort(reason);
  await rejected;
  for (const signal of active) {
    assert.equal(signal.aborted, true);
    assert.equal(signal.reason, reason);
  }
  const result = await independent;
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "17\n");
  assert.equal((await shell.exec("trap ':' DEBUG; :; trap - DEBUG")).exitCode, 0);
});

test("disposing during execution cleanup aborts retained trap event signals", async context => {
  const entered = deferred();
  const release = deferred();
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), extensions: [{
    name: "retain-cleanup", create: () => ({ builtins: [], start(invocation) {
      invocation.registerExecutionCleanup!(async () => {
        entered.resolve();
        await release.promise;
      });
    } }),
  }] });
  context.after(() => { release.resolve(); return shell.dispose(); });
  const any = AbortSignal.any;
  const signals: AbortSignal[] = [];
  context.mock.method(AbortSignal, "any", (inputs: AbortSignal[]) => {
    const signal = any(inputs);
    signals.push(signal);
    return signal;
  });
  const pending = shell.exec("trap ':' DEBUG; :; trap - DEBUG");
  const rejected = assert.rejects(pending, { message: "Shell is disposed" });
  await entered.promise;
  const active = signals.filter(signal => !signal.aborted);
  assert.ok(active.length > 0);
  const disposal = shell.dispose();
  release.resolve();
  await disposal;
  await rejected;
  for (const signal of active) {
    assert.equal(signal.aborted, true);
    assert.equal(signal.reason.message, "Shell is disposed");
  }
});

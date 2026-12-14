import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

test("working memory is shared by nested commands and released after failure", async t => {
  const { shell, commands } = setup();
  t.after(() => shell.dispose());
  let allocations = 0;
  commands.register({ name: "allocate", async execute(context) {
    const release = context.memoryBudget?.reserve(8);
    allocations++;
    try {
      if (context.args.length) return await context.invoke!("allocate", []);
      return { exitCode: 0 };
    } finally { release?.(); release?.(); }
  } });
  await assert.rejects(shell.exec("allocate nested", { limits: { maxMemoryBytes: 12 } }), { limit: "maxMemoryBytes" });
  assert.equal(allocations, 1);
  assert.equal((await shell.exec("allocate nested; allocate", { limits: { maxMemoryBytes: 16 } })).exitCode, 0);
  assert.equal(allocations, 4);
  await assert.rejects(shell.exec("allocate", { limits: { maxMemoryBytes: 0 } }), { limit: "maxMemoryBytes" });
  assert.equal(allocations, 4);
  assert.equal((await shell.exec("allocate")).exitCode, 0);
});

test("pipeline stages share live reservations and cancellation runs cleanup", async t => {
  const { shell, commands } = setup();
  t.after(() => shell.dispose());
  let live = 0;
  commands.register({ name: "hold", async execute(context) {
    const release = context.memoryBudget?.reserve(8);
    live++;
    context.registerCleanup!(() => { release?.(); live--; });
    await context.stdout.write(Uint8Array.of(1));
    await new Promise<void>((resolve, reject) => {
      context.signal.addEventListener("abort", () => reject(context.signal.reason), { once: true });
      if (context.signal.aborted) reject(context.signal.reason);
    });
    return { exitCode: 0 };
  } });
  commands.register({ name: "consume", async execute(context) {
    for await (const bytes of context.stdin) {
      assert.equal(bytes[0], 1);
      const release = context.memoryBudget?.reserve(8);
      release?.();
    }
    return { exitCode: 0 };
  } });
  await assert.rejects(shell.exec("hold | consume", { limits: { maxMemoryBytes: 12 } }), { limit: "maxMemoryBytes" });
  assert.equal(live, 0);
  const controller = new AbortController(), reason = new Error("cancel allocation");
  const running = shell.exec("hold", { signal: controller.signal, stdout: { async write() { controller.abort(reason); } } });
  await assert.rejects(running, error => error === reason);
  assert.equal(live, 0);
});

test("omitted and unlimited memory limits preserve command defaults", async t => {
  const { shell, commands } = setup();
  t.after(() => shell.dispose());
  commands.register({ name: "inspect", async execute(context) {
    assert.equal(context.memoryBudget, undefined);
    return { exitCode: 0 };
  } });
  assert.equal((await shell.exec("inspect")).exitCode, 0);
  assert.equal((await shell.exec("inspect", { limits: { maxMemoryBytes: Infinity } })).exitCode, 0);
});

test("optimized built-in dispatch retains the working-memory budget", async t => {
  const { Shell } = await import("../../src/shell/index.js");
  const { createMemoryFuseFileSystem } = await import("../../src/fs/memory/index.js");
  const { builtInDirectContextExecutors } = await import("../../src/contracts/index.js");
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  t.after(() => shell.dispose());
  const execute = (context: import("../../src/contracts/index.js").CommandContext) => {
    const release = context.memoryBudget?.reserve(8);
    release?.();
    return { exitCode: 0 };
  };
  builtInDirectContextExecutors.add(execute);
  shell.use({ name: "memory-check", setup(host) { host.commands.register({ name: "memory-check", execute }); } });
  assert.equal((await shell.exec("memory-check")).exitCode, 0);
  await assert.rejects(shell.exec("memory-check", { limits: { maxMemoryBytes: 4 } }), /maxMemoryBytes/);
});

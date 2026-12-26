import assert from "node:assert/strict";
import { AsyncLocalStorage, createHook } from "node:async_hooks";
import { test } from "node:test";
import { Shell } from "../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

test("dirs with a longer HOME creates promises per checkpoint", async context => {
  const counts: number[] = [];
  const execution = new AsyncLocalStorage<boolean>();
  context.after(() => execution.disable());
  for (const length of [8, 4000]) {
    const home = `/${"abc/".repeat(length / 4)}home`;
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { HOME: home } });
    let promises = 0;
    // Shared test processes can create unrelated promises while dirs yields.
    const hook = createHook({ init(_id, type) { if (type === "PROMISE" && execution.getStore()) promises++; } });
    try {
      hook.enable();
      const result = await execution.run(true, () => shell.exec("for i in {1..4}; do dirs +0; done"));
      hook.disable();
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "/\n".repeat(4));
      assert.equal(result.stderr, "");
      counts.push(promises);
      assert.ok(promises - counts[0]! < 32 * 4 * Math.ceil(home.length / 128) + 512,
        `per-character promises: ${counts.join(", ")}`);
    } finally { hook.disable(); await shell.dispose(); }
  }
  context.diagnostic(`promise counts: ${counts.join(", ")}`);
});

test("dirs observes HOME changes and abbreviates only complete Unicode prefixes", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    HOME=/home/é; dirs -p
    HOME=/home/🙂; dirs -p
    HOME=/home/é/; dirs +1
    HOME=/; dirs +0
    HOME=; dirs +1
    unset HOME; dirs +1
  `, { state: { cwd: "/", directoryStack: ["/home/é", "/home/é/🙂", "/home/éx", "/home/🙂"] } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "/\n~\n~/🙂\n/home/éx\n/home/🙂\n/\n/home/é\n/home/é/🙂\n/home/éx\n~\n/home/é\n/\n/home/é\n/home/é\n");
  assert.equal(result.stderr, "");
});

test("dirs validates unused Unicode HOME and charges each display", async context => {
  // The emoji crosses a work checkpoint after scanning cwd and +0.
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { HOME: `/${"a".repeat(120)}🙂é` } });
  context.after(() => shell.dispose());
  for (const [limits, diagnostic] of [
    [{ maxCdPathBytes: 127, maxCdWork: 136, maxDirectoryStackOutputBytes: 2 }, ""],
    [{ maxCdPathBytes: 126 }, "HOME byte limit exceeded"],
    [{ maxCdWork: 135 }, "helper work limit exceeded"],
    [{ maxCdPathBytes: 126, maxCdWork: 126 }, "helper work limit exceeded"],
    [{ maxCdPathBytes: 126, maxCdWork: 131 }, "HOME byte limit exceeded"],
    [{ maxDirectoryStackOutputBytes: 1 }, "display byte limit exceeded"],
  ] as const) {
    const result = await shell.exec("dirs +0; dirs +0", { limits });
    assert.equal(result.exitCode, diagnostic ? 1 : 0);
    assert.equal(result.stdout, diagnostic ? "" : "/\n/\n");
    assert.equal(result.stderr, diagnostic ? `shell: line 1: dirs: ${diagnostic}\n`.repeat(2) : "");
  }
});

test("dirs HOME validation yields for cancellation before output", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { HOME: `/${"a".repeat(32_768)}` } });
  context.after(() => shell.dispose());
  const controller = new AbortController();
  const reason = Object.freeze({ cancelled: "HOME validation" });
  let timer: NodeJS.Immediate | undefined;
  let writes = 0;
  shell.use((command, next) => {
    if (command.command === "dirs") timer = setImmediate(() => controller.abort(reason));
    return next();
  });
  try {
    await assert.rejects(shell.exec("dirs +0", {
      signal: controller.signal,
      stdout: { async write() { writes++; } },
    }), error => error === reason);
    assert.equal(writes, 0);
  } finally { clearImmediate(timer); }
});

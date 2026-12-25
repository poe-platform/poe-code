import assert from "node:assert/strict";
import test from "node:test";
import { createRustWasmBash, RustWasmBash } from "./index.js";

for (const maxBackgroundJobs of [undefined, 0, 100000]) {
  test(`public Rust-WASM enforces maxBackgroundJobs=${maxBackgroundJobs}`, {skip: !WebAssembly.Suspending}, async () => {
    const shell = await createRustWasmBash({
      forceNative: true, cwd: "/workspace", env: {LC_ALL: "C", PATH: ""},
      limits: maxBackgroundJobs === undefined ? {} : {maxBackgroundJobs},
    });
    try {
      const run = () => shell.exec("printf child & wait", {signal: AbortSignal.timeout(2000)});
      if (maxBackgroundJobs === 0) {
        await assert.rejects(run(), {name: "ShellLimitError", limit: "maxBackgroundJobs"});
        await assert.rejects(shell.exec("touch /unreachable & wait"), {name: "ShellLimitError", limit: "maxBackgroundJobs"});
        assert.equal((await shell.exec("test ! -e /unreachable")).exitCode, 0);
        assert.equal((await shell.exec("printf foreground")).stdout, "foreground");
      } else {
        const out = await run();
        assert.deepEqual([out.exitCode, out.stdout, out.stderr], [0, "child", ""]);
        await assert.rejects(shell.exec("printf child & wait", {limits: {maxCommands: 0}}), {
          name: "ShellLimitError", limit: "maxCommands",
        });
      }
      assert.equal(shell._companion, null);
    } finally { await shell.dispose(); }
  });
}

test("public Rust-WASM shares background capacity and releases completed jobs", {skip: !WebAssembly.Suspending}, async () => {
  const shell = await createRustWasmBash({forceNative: true, limits: {maxBackgroundJobs: 1, maxLoopIterations: 64}});
  try {
    for (const script of [
      "{ touch /unreachable & wait; } & wait",
      "{ while :; do :; done; } & touch /unreachable & wait",
    ]) {
      await assert.rejects(shell.exec(script, {signal: AbortSignal.timeout(2000)}), {
        name: "ShellLimitError", limit: "maxBackgroundJobs",
      });
      assert.equal((await shell.exec("test ! -e /unreachable")).exitCode, 0);
    }
    const out = await shell.exec("printf first & wait; printf second & wait", {signal: AbortSignal.timeout(2000)});
    assert.deepEqual([out.exitCode, out.stdout, out.stderr], [0, "firstsecond", ""]);
    const cancelled = await shell.exec("{ while :; do :; done; } & kill $!; wait $!; printf recovered & wait", {signal: AbortSignal.timeout(2000)});
    assert.deepEqual([cancelled.exitCode, cancelled.stdout, cancelled.stderr], [0, "recovered", ""]);
  } finally { await shell.dispose(); }
});

test("public Rust-WASM enforces background limits supplied per execution", {skip: !WebAssembly.Suspending}, async () => {
  const shell = await createRustWasmBash({forceNative: true});
  try {
    await assert.rejects(shell.exec("touch /unreachable & wait", {limits: {maxBackgroundJobs: 0}}), {
      name: "ShellLimitError", limit: "maxBackgroundJobs",
    });
    assert.equal((await shell.exec("test ! -e /unreachable")).exitCode, 0);
    const out = await shell.exec("printf child & wait", {limits: {maxBackgroundJobs: 1}});
    assert.deepEqual([out.exitCode, out.stdout, out.stderr], [0, "child", ""]);
  } finally { await shell.dispose(); }
});

test("native Wasm background work overlaps foreground and wait retains its status", {skip: !WebAssembly.Suspending}, async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    const out = await shell.exec("{ while [ ! -e /ready ]; do :; done; printf child; exit 7; } & printf foreground; touch /ready; wait $!; printf ':%s' \"$?\"", {limits: {maxLoopIterations: 64}});
    assert.deepEqual([out.stdout, out.stderr, out.exitCode], ["foregroundchild:7", "", 0]);
    const killed = await shell.exec("{ while :; do :; done; touch /unreachable; } & kill $!; wait $!; printf '%s' \"$?\"; test ! -e /unreachable");
    assert.deepEqual([killed.stdout, killed.stderr, killed.exitCode], ["143", "", 0]);
    const ordinary = await shell.exec("printf before; false; printf ':%s' \"$?\"");
    assert.deepEqual([ordinary.stdout, ordinary.stderr, ordinary.exitCode], ["before:1", "", 0]);
    for (const [setup, fd] of [["", "0"], ["exec 3<&0;", "3"]]) {
      const shared = await shell.exec(`{ ${setup} { read -r first; printf '%s;' "$first"; } <&${fd} & wait $!; read -r second; printf '%s' "$second"; } <<< $'one\\ntwo'`);
      assert.deepEqual([shared.stdout, shared.stderr, shared.exitCode], ["one;two", "", 0]);
    }
    const saved = await shell.exec("(exit 17) & saved=$!; wait $saved; { while [ ! -e /again ]; do :; done; } & active=$!; wait -n $saved $active; printf '%s' \"$?\"; touch /again; wait $active", {limits: {maxLoopIterations: 32}});
    assert.deepEqual([saved.stdout, saved.stderr, saved.exitCode], ["17", "", 0]);
    assert.equal(shell._companion, null);
  } finally { await shell.dispose(); }
});

test("Wasm background plugins can await work performed by the foreground", {skip: !WebAssembly.Suspending, timeout: 3000}, async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  const entered = Promise.withResolvers(), released = Promise.withResolvers();
  shell.use({name: "background-gates", setup(host) {
    host.commands.register({name: "hold", async execute(ctx) {
      await ctx.stdout.write(new TextEncoder().encode("first"));
      entered.resolve();
      await released.promise;
      await ctx.stdout.write(new TextEncoder().encode("last"));
      return {exitCode: 7};
    }});
    host.commands.register({name: "release", async execute(ctx) {
      await entered.promise;
      await ctx.stdout.write(new TextEncoder().encode("middle"));
      released.resolve();
      return {exitCode: 0};
    }});
  }});
  try {
    const out = await shell.exec("hold & release; wait $!; printf ':%s' \"$?\"", {signal: AbortSignal.timeout(2000)});
    assert.deepEqual([out.stdout, out.stderr, out.exitCode], ["firstmiddlelast:7", "", 0]);
  } finally { released.resolve(); entered.resolve(); await shell.dispose(); }
});

test("killing a Wasm background sleep wakes its timer and preserves foreground work", {skip: !WebAssembly.Suspending, timeout: 3000}, async t => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  const entered = Promise.withResolvers(), timeout = globalThis.setTimeout;
  t.mock.method(globalThis, "setTimeout", (run, ms, ...args) => {
    const timer = timeout(run, ms, ...args);
    if (ms === 60000) entered.resolve();
    return timer;
  });
  shell.use({name: "timer-gate", setup(host) {
    host.commands.register({name: "timer-ready", async execute() { await entered.promise; return {exitCode: 0}; }});
  }});
  try {
    const out = await shell.exec("{ sleep 60; touch /late; } & timer-ready; printf foreground; kill $!; wait $!; printf ':%s' \"$?\"; test ! -e /late", {signal: AbortSignal.timeout(2000)});
    assert.deepEqual([out.stdout, out.stderr, out.exitCode], ["foreground:143", "", 0]);
  } finally { entered.resolve(); await shell.dispose(); }
});

test("synchronous Wasm background requests fail before scheduling a child", () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    const out = shell.execSync("touch /late &");
    assert.equal(out.exitCode, 1);
    assert.match(out.stderr, /asynchronous WebAssembly Promise Integration/);
    assert.equal(shell.execSync("test ! -e /late").exitCode, 0);
  } finally { void shell.dispose(); }
});

import assert from "node:assert/strict";
import { createHook } from "node:async_hooks";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError } from "../../src/contracts/index.js";
import type { ShellExtensionInstance, ShellExtensionScope } from "../../src/shell/extensions.js";
import { setup } from "./helpers.js";

for (const prefix of ["", "a=(v);"]) test(`file reads do not rebuild unrelated saved locals: ${prefix || "scalars"}`, async context => {
  const counts: number[] = [];
  const walks: number[] = [];
  for (const count of [20, 500]) {
    const { shell, fs } = setup();
    let measuring = false, promises = 0, iterations = 0;
    const hook = createHook({ init(_id, type) { if (measuring && type === "PROMISE") promises++; } });
    const iterator = Map.prototype[Symbol.iterator];
    Map.prototype[Symbol.iterator] = function () {
      if (measuring && this.size === count && this.has("v0")) iterations++;
      return iterator.call(this);
    };
    shell.register({ name: "begin", execute() { measuring = true; return { exitCode: 0 }; } });
    shell.register({ name: "end", execute() { measuring = false; return { exitCode: 0 }; } });
    try {
      await writeFuseFile(fs, "/input", new Uint8Array([65]));
      const locals = Array.from({ length: count }, (_, i) => `v${i}=x`).join(" ");
      hook.enable();
      const result = await shell.exec(`f() { ${prefix} local ${locals}; begin; for ((i=0;i<8;i++)); do x=$(</input); done; end; }; f; args "$x"`);
      hook.disable();
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, '["A"]');
      counts.push(promises);
      walks.push(iterations);
    } finally {
      hook.disable();
      Map.prototype[Symbol.iterator] = iterator;
      await shell.dispose();
    }
  }
  context.diagnostic(`promises: ${counts}; saved-local walks: ${walks}`);
  assert.deepEqual(walks, [0, 0]);
  assert.ok(counts[1]! - counts[0]! < 512, `per-local read work: ${counts}`);
});

test("file targets expand in the local caller while ordinary substitutions remain isolated", async context => {
  const { shell, fs } = setup();
  context.after(() => shell.dispose());
  await writeFuseFile(fs, "/row0", new Uint8Array([65]));
  await writeFuseFile(fs, "/row1", new Uint8Array([66]));
  const result = await shell.exec(`
    a=(outer); i=outer; path=outer
    f() {
      local a=(inner) i=0 path
      first=$(<"/row$((i++))")
      second=$(<"\${path:=/row1}")
      child=$(i=99; a[0]=child; args "$i" "\${a[0]}")
      args "$first" "$second" "$i" "$path" "\${a[0]}" "$child"
    }
    f; args "$i" "$path" "\${a[0]}"
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, '["A","B","1","/row1","inner","[\\"99\\",\\"child\\"]"]["outer","outer","outer"]');
});

test("file substitutions retain extension local scopes and cleanup", async context => {
  let forks = 0, cleaned = 0, checkpoints = 0;
  function instance(scope?: ShellExtensionScope): ShellExtensionInstance {
    return {
      builtins: [],
      fork(childScope) { if (childScope === "substitution") forks++; return instance(childScope); },
      start(command) { if (scope === "substitution") command.registerCleanup(() => { cleaned++; }); },
      checkpoint(point, command) {
        if (point === "source-input-read") {
          checkpoints++;
          assert.equal(command.variable("value"), "local");
        }
      },
      async event(event, command) {
        if (scope !== "substitution" || event !== "exit") return;
        assert.equal(command.variable("value"), "local");
        assert.equal(await command.evaluate('local value=hook; args "$value"'), 0);
      },
    };
  }
  const { shell, fs } = setup({ extensions: [{ name: "file-reader", create: () => instance() }] });
  context.after(() => shell.dispose());
  await writeFuseFile(fs, "/input", new Uint8Array([65]));
  const result = await shell.exec('a=(v); value=outer; f() { local value=local; result=$(</input); args "$result" "$value"; }; f; args "$value"');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, '["A[\\"hook\\"]","local"]["outer"]');
  assert.equal(forks, 1);
  assert.equal(checkpoints, 1);
  assert.equal(cleaned, 1);
});

for (const failure of ["read", "cancel", "limit"] as const) test(`file substitutions release input after ${failure} failure with saved locals`, async context => {
  const { shell, fs } = setup();
  context.after(() => shell.dispose());
  await writeFuseFile(fs, "/input", new Uint8Array([65, 66]));
  const controller = new AbortController();
  const reason = new Error("cancel file read");
  const open = fs.open.bind(fs), release = fs.release.bind(fs), read = fs.read.bind(fs);
  let opened = 0, closed = 0;
  fs.open = async (...args) => { const handle = await open(...args); opened++; return handle; };
  fs.release = async (...args) => { await release(...args); closed++; };
  if (failure !== "limit") fs.read = async () => {
    if (failure === "read") throw new FsError("EIO");
    controller.abort(reason);
    throw reason;
  };
  const source = 'a=(v); value=outer; f() { local value=local; x=$(</input); args "$?" "$value"; }; f; args "$value"';
  if (failure === "read") {
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, '["1","local"]["outer"]');
    assert.equal(result.stderr, "shell: line 1: EIO: input/output error\n");
  } else {
    const pending = shell.exec(source, failure === "cancel" ? { signal: controller.signal } : { limits: { maxOutputBytes: 1 } });
    await assert.rejects(pending, error => failure === "cancel" ? error === reason : error instanceof Error && error.message.includes("maxOutputBytes"));
  }
  assert.equal(opened, 1);
  assert.equal(closed, opened);
  fs.read = read;
  const recovered = await shell.exec('a=(v); f() { local value=local; x=$(</input); }; f; args "$x"');
  assert.equal(recovered.exitCode, 0, recovered.stderr);
  assert.equal(recovered.stdout, '["AB"]');
  assert.equal(closed, opened);
});
